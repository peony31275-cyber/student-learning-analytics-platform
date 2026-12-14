/**
 * Who may see what on a risk alert.
 *
 * Staff annotate alerts with a private intervention note. Students may read
 * the explanation of their own score, never the note or the staff workflow
 * around it, and nobody may read alerts outside their row scope.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { STUDENT_TIPS } from '../src/services/risk-views.js';
import {
  type World,
  buildWorld,
  createStudent,
  createUser,
  enroll,
  loginAs,
  resetDb,
} from './helpers/factories.js';

const PRIVATE_NOTE = 'PRIVATE-NOTE: family situation discussed with counselor';

/** Four graded quizzes and six sessions in one course: the student ends up HIGH risk. */
async function seedStrugglingStudent(courseId: string, studentId: string) {
  const scores = [85, 80, 50, 45];
  for (let i = 0; i < scores.length; i++) {
    const a = await prisma.assessment.create({
      data: {
        courseId,
        title: `Quiz ${i}`,
        type: 'QUIZ',
        maxScore: 100,
        weight: 1,
        dueDate: new Date(Date.UTC(2026, 8, 7 + i * 7)),
      },
    });
    await prisma.grade.create({ data: { assessmentId: a.id, studentId, score: scores[i]! } });
  }
  for (let d = 0; d < 6; d++) {
    await prisma.attendance.create({
      data: {
        courseId,
        studentId,
        date: new Date(Date.UTC(2026, 8, 7 + d * 2)),
        status: d < 2 ? 'ABSENT' : 'PRESENT',
      },
    });
  }
}

describe('Risk alert visibility', () => {
  let w: World;
  let alertA: { id: string };

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld();
    await seedStrugglingStudent(w.courseA.id, w.studentA.id);
    const teacherA = await loginAs(w.teacherA.email);
    expect((await teacherA.post('/api/v1/risk-alerts/recalculate').send({})).status).toBe(200);
    alertA = await prisma.riskAlert.findFirstOrThrow({
      where: { studentId: w.studentA.id, courseId: w.courseA.id },
      select: { id: true },
    });
    const noted = await teacherA
      .patch(`/api/v1/risk-alerts/${alertA.id}`)
      .send({ status: 'ACKNOWLEDGED', note: PRIVATE_NOTE });
    expect(noted.status).toBe(200);
  });

  describe('students', () => {
    it('get their own risk explanation without the note or staff workflow fields', async () => {
      const student = await loginAs(w.studentUser.email);
      const res = await student.get(`/api/v1/students/${w.studentA.id}/risk`);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('PRIVATE-NOTE');

      expect(res.body.data).toHaveLength(1);
      const [alert] = res.body.data;
      expect(Object.keys(alert).sort()).toEqual(
        ['computedAt', 'course', 'factors', 'id', 'level', 'previousLevel', 'score'].sort(),
      );
      expect(alert).toMatchObject({ id: alertA.id, level: 'HIGH', course: { id: w.courseA.id } });
      for (const f of alert.factors) {
        expect(Object.keys(f).sort()).toEqual(
          ['message', 'points', 'rule', 'severity', 'suggestion', 'threshold', 'value'].sort(),
        );
      }
    });

    it('still get an explanation that adds up, with tips written for them', async () => {
      const stored = await prisma.riskAlert.findUniqueOrThrow({ where: { id: alertA.id } });
      const storedFactors = stored.factors as { rule: string; suggestion: string }[];

      const student = await loginAs(w.studentUser.email);
      const [alert] = (await student.get(`/api/v1/students/${w.studentA.id}/risk`)).body.data;

      expect(alert.factors.map((f: { rule: string }) => f.rule)).toEqual(
        storedFactors.map((f) => f.rule),
      );
      const points = alert.factors.reduce((s: number, f: { points: number }) => s + f.points, 0);
      expect(alert.score).toBe(Math.min(100, points));
      for (const f of alert.factors) {
        expect(f.message).toMatch(/threshold|dropped|below/);
        expect(f.suggestion).toBe(STUDENT_TIPS[f.rule as keyof typeof STUDENT_TIPS]);
        // The staff action stored on the alert is about the student, not for them.
        const staff = storedFactors.find((s) => s.rule === f.rule)!.suggestion;
        expect(f.suggestion).not.toBe(staff);
      }
    });

    it('never receive the note or alert workflow status from any endpoint they can call', async () => {
      const student = await loginAs(w.studentUser.email);
      const paths = [
        `/api/v1/students/${w.studentA.id}`,
        `/api/v1/students/${w.studentA.id}/risk`,
        `/api/v1/students/${w.studentA.id}/grades`,
        `/api/v1/students/${w.studentA.id}/attendance`,
        `/api/v1/analytics/students/${w.studentA.id}/progress`,
        `/api/v1/courses`,
        `/api/v1/courses/${w.courseA.id}`,
        `/api/v1/courses/${w.courseA.id}/assessments`,
      ];
      for (const path of paths) {
        const res = await student.get(path);
        expect(res.status, path).toBe(200);
        const body = JSON.stringify(res.body);
        expect(body, path).not.toContain('PRIVATE-NOTE');
        expect(body, path).not.toContain('ACKNOWLEDGED');
      }
      const profile = await student.get(`/api/v1/students/${w.studentA.id}`);
      expect(profile.body.data.riskAlerts).toHaveLength(1);
      expect(profile.body.data.riskAlerts[0]).not.toHaveProperty('status');
      expect(profile.body.data.riskLevel).toBe('HIGH');
    });

    it("cannot read another student's risk, including a classmate's", async () => {
      const classmateUser = await createUser(w.school.id, 'STUDENT');
      const classmate = await createStudent(w.school.id, { userId: classmateUser.id });
      await enroll(classmate.id, w.courseA.id);

      const student = await loginAs(w.studentUser.email);
      expect((await student.get(`/api/v1/students/${w.studentB.id}/risk`)).status).toBe(404);
      expect((await student.get(`/api/v1/students/${classmate.id}/risk`)).status).toBe(404);
      expect((await student.get(`/api/v1/risk-alerts/${alertA.id}`)).status).toBe(403);
      expect(
        (await student.patch(`/api/v1/risk-alerts/${alertA.id}`).send({ status: 'RESOLVED' }))
          .status,
      ).toBe(403);

      const classmateAgent = await loginAs(classmateUser.email);
      const res = await classmateAgent.get(`/api/v1/students/${w.studentA.id}/risk`);
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('PRIVATE-NOTE');
    });
  });

  describe('teachers', () => {
    it('see the note on alerts in the courses they teach', async () => {
      const teacherA = await loginAs(w.teacherA.email);
      const risk = await teacherA.get(`/api/v1/students/${w.studentA.id}/risk`);
      expect(risk.status).toBe(200);
      expect(risk.body.data[0]).toMatchObject({ note: PRIVATE_NOTE, status: 'ACKNOWLEDGED' });
      expect(risk.body.data[0]).toHaveProperty('metrics');

      const one = await teacherA.get(`/api/v1/risk-alerts/${alertA.id}`);
      expect(one.body.data.note).toBe(PRIVATE_NOTE);
      const list = await teacherA.get('/api/v1/risk-alerts');
      expect(list.body.data.map((a: { note: string }) => a.note)).toContain(PRIVATE_NOTE);
    });

    it("cannot read or change another teacher's alerts, even for a shared student", async () => {
      // studentA is now also in teacher B's course, with its own alert there.
      await enroll(w.studentA.id, w.courseB.id);
      await seedStrugglingStudent(w.courseB.id, w.studentA.id);
      const teacherB = await loginAs(w.teacherB.email);
      await teacherB.post('/api/v1/risk-alerts/recalculate').send({});

      const risk = await teacherB.get(`/api/v1/students/${w.studentA.id}/risk`);
      expect(risk.status).toBe(200);
      expect(risk.body.data.map((a: { course: { id: string } }) => a.course.id)).toEqual([
        w.courseB.id,
      ]);
      expect(JSON.stringify(risk.body)).not.toContain('PRIVATE-NOTE');

      const list = await teacherB.get('/api/v1/risk-alerts');
      expect(list.body.data.map((a: { id: string }) => a.id)).not.toContain(alertA.id);
      expect((await teacherB.get(`/api/v1/risk-alerts/${alertA.id}`)).status).toBe(404);
      const overwrite = await teacherB
        .patch(`/api/v1/risk-alerts/${alertA.id}`)
        .send({ status: 'RESOLVED', note: 'overwritten' });
      expect(overwrite.status).toBe(404);

      const after = await prisma.riskAlert.findUniqueOrThrow({ where: { id: alertA.id } });
      expect(after).toMatchObject({ note: PRIVATE_NOTE, status: 'ACKNOWLEDGED' });
    });

    it('cannot read the risk of a student outside their courses', async () => {
      const teacherB = await loginAs(w.teacherB.email);
      expect((await teacherB.get(`/api/v1/students/${w.studentA.id}/risk`)).status).toBe(404);
    });
  });

  describe('admins', () => {
    it('see every alert of their own school, note included', async () => {
      const admin = await loginAs(w.admin.email);
      const risk = await admin.get(`/api/v1/students/${w.studentA.id}/risk`);
      expect(risk.status).toBe(200);
      expect(risk.body.data[0].note).toBe(PRIVATE_NOTE);
      expect((await admin.get(`/api/v1/risk-alerts/${alertA.id}`)).body.data.note).toBe(
        PRIVATE_NOTE,
      );
    });

    it('cannot read or change alerts of another school', async () => {
      const otherAdmin = await loginAs(w.otherAdmin.email);
      const risk = await otherAdmin.get(`/api/v1/students/${w.studentA.id}/risk`);
      expect(risk.status).toBe(404);
      expect(JSON.stringify(risk.body)).not.toContain('PRIVATE-NOTE');
      expect((await otherAdmin.get(`/api/v1/risk-alerts/${alertA.id}`)).status).toBe(404);
      const list = await otherAdmin.get('/api/v1/risk-alerts');
      expect(list.body.data).toEqual([]);
      expect(
        (await otherAdmin.patch(`/api/v1/risk-alerts/${alertA.id}`).send({ status: 'OPEN' }))
          .status,
      ).toBe(404);
      const after = await prisma.riskAlert.findUniqueOrThrow({ where: { id: alertA.id } });
      expect(after.status).toBe('ACKNOWLEDGED');
    });
  });
});
