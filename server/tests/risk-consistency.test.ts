/**
 * Risk alert consistency: which alerts count after enrollment and student
 * changes, that incremental recalculation leaves the same state a full one
 * would, and what happens when recalculation fails or runs concurrently.
 *
 * Guaranteed (enforced when alerts are read, so it cannot be skipped):
 *   alerts of dropped/completed enrollments and inactive students never count.
 * Best effort (runs after the triggering write has committed):
 *   scores are refreshed after grade, attendance, enrollment and status changes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EngineModule from '../src/domain/risk/engine.js';
import { logger } from '../src/lib/logger.js';
import { prisma } from '../src/lib/prisma.js';
import {
  type World,
  buildWorld,
  createStudent,
  loginAs,
  resetDb,
  seedStrugglingStudent,
} from './helpers/factories.js';

// Failure injection: the engine throws while `fault.failures` is above zero.
const fault = vi.hoisted(() => ({ failures: 0 }));
vi.mock('../src/domain/risk/engine.js', async (importOriginal) => {
  const actual = await importOriginal<typeof EngineModule>();
  return {
    ...actual,
    evaluateRisk: (...args: Parameters<typeof actual.evaluateRisk>) => {
      if (fault.failures > 0) {
        fault.failures--;
        throw new Error('injected evaluation failure');
      }
      return actual.evaluateRisk(...args);
    },
  };
});

type Agent = Awaited<ReturnType<typeof loginAs>>;

const alertOf = (studentId: string, courseId: string) =>
  prisma.riskAlert.findUniqueOrThrow({ where: { studentId_courseId: { studentId, courseId } } });

/** Everything that shows a risk number for course A, as teacher A sees it. */
async function visibleRisk(teacher: Agent, w: World) {
  const [alerts, overview, comparison, distribution, roster, students] = await Promise.all([
    teacher.get('/api/v1/risk-alerts'),
    teacher.get('/api/v1/analytics/overview'),
    teacher.get('/api/v1/analytics/course-comparison'),
    teacher.get('/api/v1/analytics/risk-distribution'),
    teacher.get(`/api/v1/courses/${w.courseA.id}/students`),
    teacher.get('/api/v1/students'),
  ]);
  const rosterRow = roster.body.data.find((r: { id: string }) => r.id === w.studentA.id);
  const listRow = students.body.data.find((s: { id: string }) => s.id === w.studentA.id);
  return {
    alertStudents: alerts.body.data.map((a: { student: { id: string } }) => a.student.id),
    overview: {
      riskDistribution: overview.body.data.riskDistribution,
      atRiskStudents: overview.body.data.atRiskStudents,
      openAlerts: overview.body.data.openAlerts,
    },
    comparisonHigh: comparison.body.data[0].risk.HIGH,
    distributionHigh: distribution.body.data.totals.HIGH,
    rosterRisk: rosterRow?.riskLevel ?? null,
    listRisk: listRow?.riskLevel ?? null,
  };
}

const AT_RISK = {
  overview: { riskDistribution: { LOW: 0, MEDIUM: 0, HIGH: 1 }, atRiskStudents: 1, openAlerts: 1 },
  comparisonHigh: 1,
  distributionHigh: 1,
  rosterRisk: 'HIGH',
  listRisk: 'HIGH',
};
const NOT_COUNTED = {
  alertStudents: [],
  overview: { riskDistribution: { LOW: 0, MEDIUM: 0, HIGH: 0 }, atRiskStudents: 0, openAlerts: 0 },
  comparisonHigh: 0,
  distributionHigh: 0,
  rosterRisk: null,
};

/** Alert state without timestamps, to compare incremental and full recalculation. */
async function alertState() {
  const rows = await prisma.riskAlert.findMany({
    select: { studentId: true, courseId: true, level: true, score: true, status: true },
    orderBy: [{ courseId: 'asc' }, { studentId: 'asc' }],
  });
  return rows;
}

describe('risk alert consistency', () => {
  let w: World;
  let teacher: Agent;
  let quizzes: { id: string }[];

  beforeEach(async () => {
    fault.failures = 0;
    await resetDb();
    w = await buildWorld();
    ({ assessments: quizzes } = await seedStrugglingStudent(w.courseA.id, w.studentA.id));
    teacher = await loginAs(w.teacherA.email);
    expect((await teacher.post('/api/v1/risk-alerts/recalculate').send({})).status).toBe(200);
  });
  afterEach(() => vi.restoreAllMocks());

  describe('dropping and reactivating an enrollment', () => {
    it('a dropped enrollment stops counting at once, everywhere, without a recalculation', async () => {
      expect(await visibleRisk(teacher, w)).toMatchObject({
        alertStudents: [w.studentA.id],
        ...AT_RISK,
      });
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { studentId: w.studentA.id, courseId: w.courseA.id },
      });
      const drop = await teacher
        .patch(`/api/v1/enrollments/${enrollment.id}`)
        .send({ status: 'DROPPED' });
      expect(drop.status).toBe(200);

      expect(await visibleRisk(teacher, w)).toMatchObject(NOT_COUNTED);
      const student = await loginAs(w.studentUser.email);
      expect((await student.get(`/api/v1/students/${w.studentA.id}/risk`)).body.data).toEqual([]);
      const profile = await teacher.get(`/api/v1/students/${w.studentA.id}`);
      expect(profile.body.data.riskLevel).toBeNull();
    });

    it('keeps the dropped alert and its note as history, listed on request', async () => {
      const alert = await alertOf(w.studentA.id, w.courseA.id);
      await teacher
        .patch(`/api/v1/risk-alerts/${alert.id}`)
        .send({ status: 'ACKNOWLEDGED', note: 'Weekly check-ins agreed' });
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { studentId: w.studentA.id },
      });
      await teacher.patch(`/api/v1/enrollments/${enrollment.id}`).send({ status: 'COMPLETED' });
      await teacher.post('/api/v1/risk-alerts/recalculate').send({});

      const history = await teacher.get('/api/v1/risk-alerts?includeInactive=true');
      expect(history.body.data).toHaveLength(1);
      expect(history.body.data[0]).toMatchObject({
        id: alert.id,
        note: 'Weekly check-ins agreed',
        status: 'ACKNOWLEDGED',
        enrollment: { status: 'COMPLETED' },
      });
      expect((await teacher.get('/api/v1/risk-alerts')).body.data).toEqual([]);
      expect((await teacher.get(`/api/v1/risk-alerts/${alert.id}`)).status).toBe(200);
      expect((await teacher.get('/api/v1/risk-alerts?includeInactive=maybe')).status).toBe(400);
    });

    it('reactivating re-scores the enrollment immediately and keeps the history', async () => {
      const alert = await alertOf(w.studentA.id, w.courseA.id);
      await teacher
        .patch(`/api/v1/risk-alerts/${alert.id}`)
        .send({ status: 'ACKNOWLEDGED', note: 'Tutoring arranged' });
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { studentId: w.studentA.id },
      });
      await teacher.patch(`/api/v1/enrollments/${enrollment.id}`).send({ status: 'DROPPED' });
      // While dropped, the last two quizzes were regraded (e.g. by an admin import).
      for (const [i, score] of [
        [2, 95],
        [3, 98],
      ] as const) {
        await prisma.grade.updateMany({ where: { assessmentId: quizzes[i]!.id }, data: { score } });
      }

      const back = await teacher
        .patch(`/api/v1/enrollments/${enrollment.id}`)
        .send({ status: 'ACTIVE' });
      expect(back.status).toBe(200);
      const after = await alertOf(w.studentA.id, w.courseA.id);
      expect(after).toMatchObject({
        id: alert.id,
        level: 'MEDIUM',
        previousLevel: 'HIGH',
        note: 'Tutoring arranged',
      });
      expect(after.computedAt.getTime()).toBeGreaterThan(alert.computedAt.getTime());
      expect((await visibleRisk(teacher, w)).rosterRisk).toBe('MEDIUM');
    });

    it('re-enrolling through POST /enrollments re-scores the same alert row', async () => {
      const before = await alertOf(w.studentA.id, w.courseA.id);
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { studentId: w.studentA.id },
      });
      await teacher.patch(`/api/v1/enrollments/${enrollment.id}`).send({ status: 'DROPPED' });
      const res = await teacher
        .post('/api/v1/enrollments')
        .send({ studentId: w.studentA.id, courseId: w.courseA.id });
      expect(res.status).toBe(200); // 200 = reactivated the existing enrollment, 201 = created
      expect(res.body.data.status).toBe('ACTIVE');

      const after = await alertOf(w.studentA.id, w.courseA.id);
      expect(after.id).toBe(before.id);
      expect(after.computedAt.getTime()).toBeGreaterThan(before.computedAt.getTime());
      expect(await prisma.riskAlert.count({ where: { studentId: w.studentA.id } })).toBe(1);
    });
  });

  describe('new enrollments', () => {
    it('are scored when they are created, matching a full recalculation', async () => {
      const newcomer = await createStudent(w.school.id, { lastName: 'New' });
      const enrolled = await teacher
        .post('/api/v1/enrollments')
        .send({ studentId: newcomer.id, courseId: w.courseA.id });
      expect(enrolled.status).toBe(201);
      expect(await alertOf(newcomer.id, w.courseA.id)).toMatchObject({
        level: 'LOW',
        score: 0,
        status: 'RESOLVED',
      });

      const created = await teacher.post('/api/v1/students').send({
        studentNumber: 'S-NEW-2',
        firstName: 'Second',
        lastName: 'Newcomer',
        gradeLevel: 10,
        courseIds: [w.courseA.id],
      });
      expect(created.status).toBe(201);
      expect(await alertOf(created.body.data.id, w.courseA.id)).toMatchObject({ level: 'LOW' });

      const incremental = await alertState();
      await teacher.post('/api/v1/risk-alerts/recalculate').send({});
      expect(await alertState()).toEqual(incremental);
    });
  });

  describe('student status', () => {
    it('an inactive or graduated student is neither counted nor evaluated, until reactivated', async () => {
      const graduate = await teacher
        .patch(`/api/v1/students/${w.studentA.id}`)
        .send({ status: 'GRADUATED' });
      expect(graduate.status).toBe(200);
      expect(await visibleRisk(teacher, w)).toMatchObject(NOT_COUNTED);

      const summary = await teacher.post('/api/v1/risk-alerts/recalculate').send({});
      expect(summary.body.data.evaluated).toBe(0);
      const kept = await alertOf(w.studentA.id, w.courseA.id);
      expect(kept.level).toBe('HIGH');

      const reactivate = await teacher
        .patch(`/api/v1/students/${w.studentA.id}`)
        .send({ status: 'ACTIVE' });
      expect(reactivate.status).toBe(200);
      expect(await visibleRisk(teacher, w)).toMatchObject(AT_RISK);
      const rescored = await alertOf(w.studentA.id, w.courseA.id);
      expect(rescored.computedAt.getTime()).toBeGreaterThan(kept.computedAt.getTime());
    });

    it('a dropped enrollment of an inactive student cannot be reactivated', async () => {
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { studentId: w.studentA.id },
      });
      await teacher.patch(`/api/v1/enrollments/${enrollment.id}`).send({ status: 'DROPPED' });
      await teacher.patch(`/api/v1/students/${w.studentA.id}`).send({ status: 'INACTIVE' });

      const res = await teacher
        .patch(`/api/v1/enrollments/${enrollment.id}`)
        .send({ status: 'ACTIVE' });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toBe('Only active students can be enrolled');
      expect(
        (await prisma.enrollment.findUniqueOrThrow({ where: { id: enrollment.id } })).status,
      ).toBe('DROPPED');
    });
  });

  describe('performance data changes', () => {
    it('recording attendance re-scores the student without a manual recalculation', async () => {
      const before = await alertOf(w.studentA.id, w.courseA.id);
      for (let d = 0; d < 4; d++) {
        const res = await teacher.put(`/api/v1/courses/${w.courseA.id}/attendance`).send({
          date: `2026-10-0${d + 1}`,
          records: [{ studentId: w.studentA.id, status: 'PRESENT' }],
        });
        expect(res.status).toBe(200);
      }
      const after = await alertOf(w.studentA.id, w.courseA.id);
      // 8 of 10 sessions attended: 80% is no longer below the critical 80% threshold.
      expect(after.score).toBe(before.score - 25 + 10);
      expect((after.metrics as { attendanceRate: number }).attendanceRate).toBe(80);
    });

    it('moving a due date re-scores the course, because it changes which work is recent', async () => {
      const before = await alertOf(w.studentA.id, w.courseA.id);
      const res = await teacher
        .patch(`/api/v1/assessments/${quizzes[0]!.id}`)
        .send({ dueDate: '2026-10-30' });
      expect(res.status).toBe(200);
      const after = await alertOf(w.studentA.id, w.courseA.id);
      expect(after.computedAt.getTime()).toBeGreaterThan(before.computedAt.getTime());
      expect(after.score).not.toBe(before.score);

      const incremental = await alertState();
      await teacher.post('/api/v1/risk-alerts/recalculate').send({});
      expect(await alertState()).toEqual(incremental);
    });

    it('new thresholds re-score active enrollments only; history is left as it was', async () => {
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { studentId: w.studentA.id },
      });
      await teacher.patch(`/api/v1/enrollments/${enrollment.id}`).send({ status: 'DROPPED' });
      const dropped = await alertOf(w.studentA.id, w.courseA.id);

      const admin = await loginAs(w.admin.email);
      const config = (await admin.get('/api/v1/settings/risk')).body.data;
      const res = await admin
        .put('/api/v1/settings/risk')
        .send({ ...config, levels: { medium: 10, high: 20 } });
      expect(res.status).toBe(200);
      expect(res.body.data.recalculation.evaluated).toBe(1); // studentB in course B

      expect(await alertOf(w.studentA.id, w.courseA.id)).toEqual(dropped);
      expect((await visibleRisk(teacher, w)).overview).toEqual(NOT_COUNTED.overview);
    });
  });

  describe('deletes', () => {
    it('deleting a course deletes its alerts and they leave every count', async () => {
      const admin = await loginAs(w.admin.email);
      expect((await admin.get('/api/v1/analytics/overview')).body.data.atRiskStudents).toBe(1);
      expect((await admin.delete(`/api/v1/courses/${w.courseA.id}`)).status).toBe(204);
      expect(await prisma.riskAlert.count({ where: { courseId: w.courseA.id } })).toBe(0);
      expect((await admin.get('/api/v1/analytics/overview')).body.data.atRiskStudents).toBe(0);
    });

    it('the database refuses an alert without a matching enrollment', async () => {
      // studentB is not enrolled in course A.
      await expect(
        prisma.riskAlert.create({
          data: {
            studentId: w.studentB.id,
            courseId: w.courseA.id,
            level: 'HIGH',
            score: 80,
            factors: [],
            metrics: {},
          },
        }),
      ).rejects.toThrow();
    });
  });

  describe('failures', () => {
    it('a failed incremental recalculation keeps the grade write, logs, and is repaired later', async () => {
      const errors = vi.spyOn(logger, 'error');
      const before = await alertOf(w.studentA.id, w.courseA.id);

      fault.failures = 1;
      const res = await teacher
        .put(`/api/v1/assessments/${quizzes[3]!.id}/grades`)
        .send({ grades: [{ studentId: w.studentA.id, score: 99 }] });
      expect(res.status).toBe(200);
      expect(fault.failures).toBe(0);
      expect(
        Number(
          (await prisma.grade.findFirstOrThrow({ where: { assessmentId: quizzes[3]!.id } })).score,
        ),
      ).toBe(99);
      expect(errors).toHaveBeenCalledWith(
        expect.objectContaining({ courseId: w.courseA.id }),
        'Risk recalculation failed',
      );
      // Best effort: the alert still shows the score from before the write.
      expect(await alertOf(w.studentA.id, w.courseA.id)).toEqual(before);

      await teacher.post('/api/v1/risk-alerts/recalculate').send({});
      expect((await alertOf(w.studentA.id, w.courseA.id)).score).toBeLessThan(before.score);
    });

    it('a failed manual recalculation reports 500 and writes nothing for that course', async () => {
      const good = await createStudent(w.school.id, { lastName: 'Good' });
      await teacher
        .post('/api/v1/enrollments')
        .send({ studentId: good.id, courseId: w.courseA.id });
      const before = await alertState();

      fault.failures = 1; // the first of the course's two evaluations fails
      const res = await teacher.post('/api/v1/risk-alerts/recalculate').send({});
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain('injected');
      // One transaction per course: no alert of the course was half-updated.
      expect(await alertState()).toEqual(before);
    });
  });

  describe('concurrency', () => {
    it('concurrent recalculations and grade saves leave exactly one alert per enrollment', async () => {
      await prisma.riskAlert.deleteMany(); // first-ever evaluation: every write is an insert
      const admin = await loginAs(w.admin.email);
      const results = await Promise.all([
        teacher.post('/api/v1/risk-alerts/recalculate').send({}),
        teacher.post('/api/v1/risk-alerts/recalculate').send({ courseId: w.courseA.id }),
        admin.post('/api/v1/risk-alerts/recalculate').send({}),
        teacher
          .put(`/api/v1/assessments/${quizzes[1]!.id}/grades`)
          .send({ grades: [{ studentId: w.studentA.id, score: 78 }] }),
        admin.post('/api/v1/risk-alerts/recalculate').send({}),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      const rows = await prisma.riskAlert.findMany({ select: { studentId: true, courseId: true } });
      expect(rows).toHaveLength(2); // studentA in course A, studentB in course B
      expect(new Set(rows.map((r) => `${r.studentId}:${r.courseId}`)).size).toBe(2);

      const concurrent = await alertState();
      await admin.post('/api/v1/risk-alerts/recalculate').send({});
      expect(await alertState()).toEqual(concurrent);
    });

    it('an acknowledgement committed during a recalculation is not overwritten', async () => {
      const alert = await alertOf(w.studentA.id, w.courseA.id);
      expect(alert.status).toBe('OPEN');

      // A teacher's update holds the alert row while a recalculation starts.
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const rowHeld = new Promise<void>((r) => (held = r));
      const acknowledge = prisma.$transaction(
        async (tx) => {
          await tx.riskAlert.update({
            where: { id: alert.id },
            data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), note: 'Met with family' },
          });
          held();
          await gate;
        },
        { timeout: 20_000 },
      );
      await rowHeld;
      const recalculation = teacher
        .post('/api/v1/risk-alerts/recalculate')
        .send({})
        .then((r) => r);

      // Wait (no sleep) until the recalculation is blocked behind the teacher's row lock.
      await expect
        .poll(
          async () =>
            (
              await prisma.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`
            )[0]!.n,
          { timeout: 10_000, interval: 25 },
        )
        .toBeGreaterThan(0);
      release();
      await acknowledge;
      expect((await recalculation).status).toBe(200);

      expect(await alertOf(w.studentA.id, w.courseA.id)).toMatchObject({
        status: 'ACKNOWLEDGED',
        note: 'Met with family',
        level: 'HIGH',
      });
    });

    it('a recalculation waits for another one on the same course, then reads the latest data', async () => {
      const before = await alertOf(w.studentA.id, w.courseA.id);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const lockHeld = new Promise<void>((r) => (held = r));
      // Stands in for a slow recalculation of course A that is still running.
      const slow = prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${w.courseA.id}, 0))`;
          held();
          await gate;
        },
        { timeout: 20_000 },
      );
      await lockHeld;
      const recalculation = teacher
        .post('/api/v1/risk-alerts/recalculate')
        .send({ courseId: w.courseA.id })
        .then((r) => r);
      await expect
        .poll(
          async () =>
            (
              await prisma.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
            )[0]!.n,
          { timeout: 10_000, interval: 25 },
        )
        .toBe(1);

      // Committed while the recalculation is queued: it must still be taken into account.
      await prisma.grade.updateMany({
        where: { assessmentId: { in: [quizzes[2]!.id, quizzes[3]!.id] } },
        data: { score: 97 },
      });
      release();
      await slow;
      expect((await recalculation).status).toBe(200);

      const after = await alertOf(w.studentA.id, w.courseA.id);
      expect(after.level).toBe('MEDIUM');
      expect(after.score).toBeLessThan(before.score);
    });
  });
});
