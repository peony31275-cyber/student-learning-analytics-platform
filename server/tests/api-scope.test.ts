/**
 * Endpoint coverage the authorization matrix did not have yet: the routes
 * with no tests before (enrollment list, student directory, assessment delete,
 * health, school profile, student attendance) and cross-teacher and
 * cross-school checks on writes, not just reads. Every refused write also
 * checks that the database did not change.
 */
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import {
  type World,
  app,
  buildWorld,
  createCourse,
  createStudent,
  createUser,
  enroll,
  loginAs,
  resetDb,
} from './helpers/factories.js';

const UNKNOWN_ID = '6f1c3c1e-9a4b-4c2d-8e7f-1a2b3c4d5e6f';
type Agent = Awaited<ReturnType<typeof loginAs>>;

/** Course A and B each get an assessment, grades (A's graded twice) and attendance. */
async function seedCourses(w: World) {
  const teacherA = await loginAs(w.teacherA.email);
  const teacherB = await loginAs(w.teacherB.email);
  const quiz = { type: 'QUIZ', maxScore: 20, dueDate: '2026-10-01' };
  const aA = (
    await teacherA.post(`/api/v1/courses/${w.courseA.id}/assessments`).send({ ...quiz, title: 'A' })
  ).body.data;
  const aB = (
    await teacherB.post(`/api/v1/courses/${w.courseB.id}/assessments`).send({ ...quiz, title: 'B' })
  ).body.data;
  await teacherA
    .put(`/api/v1/assessments/${aA.id}/grades`)
    .send({ grades: [{ studentId: w.studentA.id, score: 15 }] });
  await teacherA
    .put(`/api/v1/assessments/${aA.id}/grades`)
    .send({ grades: [{ studentId: w.studentA.id, score: 17 }], reason: 'Regrade' });
  await teacherB
    .put(`/api/v1/assessments/${aB.id}/grades`)
    .send({ grades: [{ studentId: w.studentB.id, score: 12 }] });
  for (const [agent, courseId, studentId, date, status] of [
    [teacherA, w.courseA.id, w.studentA.id, '2026-10-01', 'PRESENT'],
    [teacherA, w.courseA.id, w.studentA.id, '2026-10-02', 'ABSENT'],
    [teacherB, w.courseB.id, w.studentB.id, '2026-10-01', 'ABSENT'],
  ] as const) {
    const res = await agent
      .put(`/api/v1/courses/${courseId}/attendance`)
      .send({ date, records: [{ studentId, status }] });
    expect(res.status).toBe(200);
  }
  const gradeA = await prisma.grade.findFirstOrThrow({ where: { assessmentId: aA.id } });
  const gradeB = await prisma.grade.findFirstOrThrow({ where: { assessmentId: aB.id } });
  const eA = await prisma.enrollment.findFirstOrThrow({ where: { studentId: w.studentA.id } });
  const eB = await prisma.enrollment.findFirstOrThrow({ where: { studentId: w.studentB.id } });
  return { teacherA, teacherB, aA, aB, gradeA, gradeB, eA, eB };
}

const statusOf = async (call: Promise<{ status: number }>) => (await call).status;

describe('API scope and coverage', () => {
  let w: World;
  let s: Awaited<ReturnType<typeof seedCourses>>;
  let admin: Agent;
  let otherAdmin: Agent;
  let student: Agent;

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld();
    s = await seedCourses(w);
    admin = await loginAs(w.admin.email);
    otherAdmin = await loginAs(w.otherAdmin.email);
    student = await loginAs(w.studentUser.email);
  });

  it('every route covered here refuses anonymous callers with 401', async () => {
    const anon = request(app);
    const calls: [string, () => Promise<{ status: number }>][] = [
      ['GET /enrollments', () => anon.get(`/api/v1/enrollments?courseId=${w.courseA.id}`)],
      ['PATCH /enrollments/:id', () => anon.patch(`/api/v1/enrollments/${s.eA.id}`).send({})],
      ['GET /students/directory', () => anon.get('/api/v1/students/directory')],
      [
        'GET /students/:id/attendance',
        () => anon.get(`/api/v1/students/${w.studentA.id}/attendance`),
      ],
      ['GET /school', () => anon.get('/api/v1/school')],
      ['PATCH /school', () => anon.patch('/api/v1/school').send({ name: 'X School' })],
      ['DELETE /assessments/:id', () => anon.delete(`/api/v1/assessments/${s.aA.id}`)],
      ['PUT /assessments/:id/grades', () => anon.put(`/api/v1/assessments/${s.aA.id}/grades`)],
      ['GET /grades/:id/history', () => anon.get(`/api/v1/grades/${s.gradeA.id}/history`)],
      ['PATCH /risk-alerts/:id', () => anon.patch(`/api/v1/risk-alerts/${UNKNOWN_ID}`)],
    ];
    for (const [label, call] of calls) {
      const res = await call();
      expect([label, res.status]).toEqual([label, 401]);
    }
    expect(await prisma.assessment.count({ where: { id: s.aA.id } })).toBe(1);
  });

  describe('GET /api/health', () => {
    it('answers without authentication and checks the database', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.data).sort()).toEqual(['status', 'time']);
      expect(res.body.data.status).toBe('ok');
      expect(new Date(res.body.data.time).toISOString()).toBe(res.body.data.time);
      expect(res.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('school profile', () => {
    it('every role reads its own school only (head counts for staff)', async () => {
      const teacher = s.teacherA;
      for (const agent of [admin, teacher]) {
        const res = await agent.get('/api/v1/school');
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({
          id: w.school.id,
          name: 'Test School',
          counts: { students: 2, teachers: 2, courses: 2 },
        });
      }
      const mine = await student.get('/api/v1/school');
      expect(mine.status).toBe(200);
      expect(mine.body.data).toMatchObject({ id: w.school.id, name: 'Test School' });
      expect(mine.body.data).not.toHaveProperty('counts');
      const other = await otherAdmin.get('/api/v1/school');
      expect(other.body.data).toMatchObject({
        id: w.otherSchool.id,
        counts: { students: 0, teachers: 0, courses: 0 },
      });
    });

    it('only an admin updates it, validated, and only their own school', async () => {
      const res = await admin
        .patch('/api/v1/school')
        .send({ name: 'Riverside High', timezone: 'America/Chicago' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ name: 'Riverside High', timezone: 'America/Chicago' });

      expect(await statusOf(admin.patch('/api/v1/school').send({}))).toBe(400);
      const short = await admin.patch('/api/v1/school').send({ name: 'R' });
      expect([short.status, short.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(await statusOf(admin.patch('/api/v1/school').send({ unknownField: 1 }))).toBe(400);
      const teacher = await s.teacherA.patch('/api/v1/school').send({ name: 'Teacher School' });
      expect([teacher.status, teacher.body.error.code]).toEqual([403, 'FORBIDDEN']);

      await otherAdmin.patch('/api/v1/school').send({ name: 'Renamed Other' });
      const [mine, theirs] = await Promise.all([
        prisma.school.findUniqueOrThrow({ where: { id: w.school.id } }),
        prisma.school.findUniqueOrThrow({ where: { id: w.otherSchool.id } }),
      ]);
      expect([mine.name, theirs.name]).toEqual(['Riverside High', 'Renamed Other']);
    });
  });

  describe('GET /enrollments', () => {
    it('needs a course or a student, and lists only what the caller may see', async () => {
      const missing = await s.teacherA.get('/api/v1/enrollments');
      expect([missing.status, missing.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);

      const own = await s.teacherA.get(`/api/v1/enrollments?courseId=${w.courseA.id}`);
      expect(own.status).toBe(200);
      expect(own.body.data.map((e: { student: { id: string } }) => e.student.id)).toEqual([
        w.studentA.id,
      ]);
      expect(own.body.meta).toMatchObject({ total: 1, page: 1 });

      expect(await statusOf(s.teacherA.get(`/api/v1/enrollments?courseId=${w.courseB.id}`))).toBe(
        404,
      );
      expect(await statusOf(s.teacherA.get(`/api/v1/enrollments?studentId=${w.studentB.id}`))).toBe(
        404,
      );
      expect(await statusOf(otherAdmin.get(`/api/v1/enrollments?courseId=${w.courseA.id}`))).toBe(
        404,
      );
      expect(await statusOf(student.get(`/api/v1/enrollments?studentId=${w.studentA.id}`))).toBe(
        403,
      );
      expect(await statusOf(s.teacherA.get('/api/v1/enrollments?courseId=not-a-uuid'))).toBe(400);
    });

    it("a shared student's enrollments are cut to the caller's courses", async () => {
      await enroll(w.studentA.id, w.courseB.id);
      const byStudent = (agent: Agent) =>
        agent
          .get(`/api/v1/enrollments?studentId=${w.studentA.id}`)
          .then((r) => r.body.data.map((e: { course: { id: string } }) => e.course.id).sort());
      expect(await byStudent(s.teacherA)).toEqual([w.courseA.id]);
      expect(await byStudent(s.teacherB)).toEqual([w.courseB.id]);
      expect(await byStudent(admin)).toEqual([w.courseA.id, w.courseB.id].sort());

      await s.teacherA.patch(`/api/v1/enrollments/${s.eA.id}`).send({ status: 'DROPPED' });
      const dropped = await admin.get(
        `/api/v1/enrollments?studentId=${w.studentA.id}&status=DROPPED`,
      );
      expect(dropped.body.data.map((e: { id: string }) => e.id)).toEqual([s.eA.id]);
    });
  });

  describe('GET /students/directory', () => {
    it('lets staff find any active student of their school, with minimal fields', async () => {
      const inactive = await createStudent(w.school.id, { lastName: 'Gone' });
      await prisma.studentProfile.update({
        where: { id: inactive.id },
        data: { status: 'INACTIVE' },
      });
      await createStudent(w.otherSchool.id, { lastName: 'Elsewhere' });

      const res = await s.teacherA.get('/api/v1/students/directory');
      expect(res.status).toBe(200);
      const ids = res.body.data.map((r: { id: string }) => r.id);
      // studentB is in teacher B's course only: findable, so teacher A can enroll them.
      expect(ids.sort()).toEqual([w.studentA.id, w.studentB.id].sort());
      for (const row of res.body.data) {
        expect(Object.keys(row).sort()).toEqual(
          ['firstName', 'gradeLevel', 'id', 'lastName', 'studentNumber'].sort(),
        );
      }

      const search = await s.teacherA.get('/api/v1/students/directory?search=bet');
      expect(search.body.data.map((r: { id: string }) => r.id)).toEqual([w.studentB.id]);
      const limited = await admin.get('/api/v1/students/directory?limit=1');
      expect(limited.body.data).toHaveLength(1);
      expect((await otherAdmin.get('/api/v1/students/directory')).body.data).toHaveLength(1);
    });

    it('is closed to students and validates its query', async () => {
      expect(await statusOf(student.get('/api/v1/students/directory'))).toBe(403);
      expect(await statusOf(admin.get('/api/v1/students/directory?limit=0'))).toBe(400);
      expect(await statusOf(admin.get('/api/v1/students/directory?limit=51'))).toBe(400);
      expect(
        await statusOf(admin.get(`/api/v1/students/directory?search=${'x'.repeat(101)}`)),
      ).toBe(400);
    });
  });

  describe('assessments', () => {
    it("reads and updates of another teacher's or school's assessment are 404 and change nothing", async () => {
      expect(await statusOf(s.teacherA.get(`/api/v1/assessments/${s.aB.id}/grades`))).toBe(404);
      expect(await statusOf(otherAdmin.get(`/api/v1/assessments/${s.aA.id}/grades`))).toBe(404);
      expect(await statusOf(student.get(`/api/v1/assessments/${s.aA.id}/grades`))).toBe(403);
      expect(
        (await admin.get(`/api/v1/assessments/${s.aB.id}/grades`)).body.data.rows,
      ).toHaveLength(1);

      const edit = { title: 'Hijacked', maxScore: 100 };
      expect(await statusOf(s.teacherA.patch(`/api/v1/assessments/${s.aB.id}`).send(edit))).toBe(
        404,
      );
      expect(await statusOf(otherAdmin.patch(`/api/v1/assessments/${s.aA.id}`).send(edit))).toBe(
        404,
      );
      expect(await statusOf(student.patch(`/api/v1/assessments/${s.aA.id}`).send(edit))).toBe(403);
      const titles = await prisma.assessment.findMany({ select: { title: true } });
      expect(titles.map((t) => t.title).sort()).toEqual(['A', 'B']);

      expect(await statusOf(s.teacherA.patch(`/api/v1/assessments/${s.aA.id}`).send({}))).toBe(400);
      expect(
        await statusOf(s.teacherA.patch(`/api/v1/assessments/${s.aA.id}`).send({ maxScore: -1 })),
      ).toBe(400);
      expect(
        await statusOf(s.teacherA.patch(`/api/v1/assessments/${s.aA.id}`).send({ type: 'ESSAY' })),
      ).toBe(400);
    });

    it('DELETE removes the assessment with its grades and history, only within scope', async () => {
      expect(await statusOf(s.teacherA.delete(`/api/v1/assessments/${s.aB.id}`))).toBe(404);
      expect(await statusOf(otherAdmin.delete(`/api/v1/assessments/${s.aA.id}`))).toBe(404);
      expect(await statusOf(student.delete(`/api/v1/assessments/${s.aA.id}`))).toBe(403);
      expect(await statusOf(s.teacherA.delete(`/api/v1/assessments/${UNKNOWN_ID}`))).toBe(404);
      expect(await statusOf(s.teacherA.delete('/api/v1/assessments/123'))).toBe(400);
      expect(await prisma.assessment.count()).toBe(2);
      expect(await prisma.grade.count()).toBe(2);

      expect(await statusOf(s.teacherA.delete(`/api/v1/assessments/${s.aA.id}`))).toBe(204);
      expect(await prisma.assessment.count({ where: { id: s.aA.id } })).toBe(0);
      expect(await prisma.grade.count({ where: { assessmentId: s.aA.id } })).toBe(0);
      expect(await prisma.gradeHistory.count({ where: { gradeId: s.gradeA.id } })).toBe(0);
      expect(await prisma.grade.count({ where: { assessmentId: s.aB.id } })).toBe(1);
      expect(await statusOf(s.teacherA.delete(`/api/v1/assessments/${s.aA.id}`))).toBe(404);

      // An admin manages every course of the school.
      expect(await statusOf(admin.delete(`/api/v1/assessments/${s.aB.id}`))).toBe(204);
    });
  });

  describe('bulk grade writes', () => {
    it("cannot write grades into another teacher's or school's assessment", async () => {
      const body = { grades: [{ studentId: w.studentB.id, score: 1 }] };
      expect(
        await statusOf(s.teacherA.put(`/api/v1/assessments/${s.aB.id}/grades`).send(body)),
      ).toBe(404);
      expect(
        await statusOf(otherAdmin.put(`/api/v1/assessments/${s.aB.id}/grades`).send(body)),
      ).toBe(404);
      expect(await statusOf(student.put(`/api/v1/assessments/${s.aA.id}/grades`).send(body))).toBe(
        403,
      );
      expect(
        Number((await prisma.grade.findUniqueOrThrow({ where: { id: s.gradeB.id } })).score),
      ).toBe(12);
      expect(await prisma.gradeHistory.count({ where: { gradeId: s.gradeB.id } })).toBe(1);

      const ok = await admin.put(`/api/v1/assessments/${s.aB.id}/grades`).send(body);
      expect(ok.status).toBe(200);
    });

    it('rejects malformed batches before writing anything', async () => {
      const put = (body: unknown) =>
        statusOf(s.teacherA.put(`/api/v1/assessments/${s.aA.id}/grades`).send(body as object));
      expect(await put({ grades: [] })).toBe(400);
      expect(
        await put({
          grades: [
            { studentId: w.studentA.id, score: 1 },
            { studentId: w.studentA.id, score: 2 },
          ],
        }),
      ).toBe(400);
      expect(await put({ grades: [{ studentId: w.studentA.id, score: -3 }] })).toBe(400);
      expect(await put({ grades: [{ studentId: 'nope', score: 3 }] })).toBe(400);
      expect(
        Number((await prisma.grade.findUniqueOrThrow({ where: { id: s.gradeA.id } })).score),
      ).toBe(17);
    });
  });

  describe('grade history', () => {
    it('is visible to the course teacher and admins of the school only', async () => {
      const own = await s.teacherA.get(`/api/v1/grades/${s.gradeA.id}/history`);
      expect(own.status).toBe(200);
      expect(own.body.data.map((h: { newScore: number }) => h.newScore)).toEqual([17, 15]);
      expect(own.body.data[0]).toMatchObject({ oldScore: 15, reason: 'Regrade' });
      expect((await admin.get(`/api/v1/grades/${s.gradeA.id}/history`)).status).toBe(200);

      expect(await statusOf(s.teacherB.get(`/api/v1/grades/${s.gradeA.id}/history`))).toBe(404);
      expect(await statusOf(s.teacherA.get(`/api/v1/grades/${s.gradeB.id}/history`))).toBe(404);
      expect(await statusOf(otherAdmin.get(`/api/v1/grades/${s.gradeA.id}/history`))).toBe(404);
      expect(await statusOf(student.get(`/api/v1/grades/${s.gradeA.id}/history`))).toBe(403);
      expect(await statusOf(s.teacherA.get(`/api/v1/grades/${UNKNOWN_ID}/history`))).toBe(404);
      expect(await statusOf(s.teacherA.get('/api/v1/grades/x/history'))).toBe(400);
    });
  });

  describe('enrollment updates', () => {
    it("cannot change another teacher's or school's enrollment", async () => {
      const drop = { status: 'DROPPED' };
      expect(await statusOf(s.teacherA.patch(`/api/v1/enrollments/${s.eB.id}`).send(drop))).toBe(
        404,
      );
      expect(await statusOf(otherAdmin.patch(`/api/v1/enrollments/${s.eA.id}`).send(drop))).toBe(
        404,
      );
      expect(await statusOf(student.patch(`/api/v1/enrollments/${s.eA.id}`).send(drop))).toBe(403);
      const rows = await prisma.enrollment.findMany({ select: { status: true } });
      expect(rows.every((r) => r.status === 'ACTIVE')).toBe(true);
      expect(await statusOf(admin.patch(`/api/v1/enrollments/${s.eB.id}`).send(drop))).toBe(200);
    });

    it('validates the status and refuses invalid transitions', async () => {
      expect(
        await statusOf(
          s.teacherA.patch(`/api/v1/enrollments/${s.eA.id}`).send({ status: 'PAUSED' }),
        ),
      ).toBe(400);
      expect(
        await statusOf(s.teacherA.patch('/api/v1/enrollments/1').send({ status: 'ACTIVE' })),
      ).toBe(400);
      expect(
        await statusOf(
          s.teacherA.patch(`/api/v1/enrollments/${UNKNOWN_ID}`).send({ status: 'ACTIVE' }),
        ),
      ).toBe(404);

      // Only active students can be (re-)enrolled, whichever endpoint is used.
      const leaver = await createStudent(w.school.id);
      await prisma.studentProfile.update({
        where: { id: leaver.id },
        data: { status: 'GRADUATED' },
      });
      const res = await s.teacherA
        .post('/api/v1/enrollments')
        .send({ studentId: leaver.id, courseId: w.courseA.id });
      expect([res.status, res.body.error.message]).toEqual([
        409,
        'Only active students can be enrolled',
      ]);
      const again = await s.teacherA
        .post('/api/v1/enrollments')
        .send({ studentId: w.studentA.id, courseId: w.courseA.id });
      expect(again.status).toBe(409);
    });
  });

  describe('risk alert updates', () => {
    it('validate the status and note', async () => {
      await s.teacherA.post('/api/v1/risk-alerts/recalculate').send({});
      const alert = await prisma.riskAlert.findFirstOrThrow({ where: { courseId: w.courseA.id } });
      const patch = (body: object) =>
        statusOf(s.teacherA.patch(`/api/v1/risk-alerts/${alert.id}`).send(body));
      expect(await patch({ status: 'DONE' })).toBe(400);
      expect(await patch({})).toBe(400);
      expect(await patch({ status: 'RESOLVED', note: 'x'.repeat(1001) })).toBe(400);
      expect(
        await statusOf(
          s.teacherA.patch(`/api/v1/risk-alerts/${UNKNOWN_ID}`).send({ status: 'OPEN' }),
        ),
      ).toBe(404);
      expect(await patch({ status: 'RESOLVED', note: 'Back on track' })).toBe(200);
    });
  });

  describe('attendance access', () => {
    it("a student reads their own attendance with filters, never someone else's", async () => {
      const res = await student.get(`/api/v1/students/${w.studentA.id}/attendance`);
      expect(res.status).toBe(200);
      expect(
        res.body.data.map((r: { date: string; status: string }) => [r.date, r.status]),
      ).toEqual([
        ['2026-10-02', 'ABSENT'],
        ['2026-10-01', 'PRESENT'],
      ]);
      expect(res.body.data[0].course).toEqual({
        id: w.courseA.id,
        code: w.courseA.code,
        name: w.courseA.name,
      });
      const ranged = await student.get(
        `/api/v1/students/${w.studentA.id}/attendance?from=2026-10-02&to=2026-10-31`,
      );
      expect(ranged.body.data).toHaveLength(1);
      const otherCourse = await student.get(
        `/api/v1/students/${w.studentA.id}/attendance?courseId=${w.courseB.id}`,
      );
      expect(otherCourse.body.data).toEqual([]);

      expect(await statusOf(student.get(`/api/v1/students/${w.studentB.id}/attendance`))).toBe(404);
      expect(
        await statusOf(student.get(`/api/v1/students/${w.studentA.id}/attendance?from=2026-02-30`)),
      ).toBe(400);
      expect(
        await statusOf(student.get(`/api/v1/students/${w.studentA.id}/attendance?from=yesterday`)),
      ).toBe(400);
    });

    it("staff see a shared student's attendance only for their own courses", async () => {
      await enroll(w.studentA.id, w.courseB.id);
      await s.teacherB.put(`/api/v1/courses/${w.courseB.id}/attendance`).send({
        date: '2026-10-05',
        records: [{ studentId: w.studentA.id, status: 'LATE' }],
      });
      const courses = async (agent: Agent) =>
        (await agent.get(`/api/v1/students/${w.studentA.id}/attendance`)).body.data.map(
          (r: { course: { id: string } }) => r.course.id,
        );
      expect(await courses(s.teacherA)).toEqual([w.courseA.id, w.courseA.id]);
      expect(await courses(s.teacherB)).toEqual([w.courseB.id]);
      expect(await courses(admin)).toHaveLength(3);
      expect(await statusOf(otherAdmin.get(`/api/v1/students/${w.studentA.id}/attendance`))).toBe(
        404,
      );
    });

    it('course attendance of another school is out of reach for reads and writes', async () => {
      const path = `/api/v1/courses/${w.courseA.id}/attendance`;
      expect(await statusOf(otherAdmin.get(`${path}?date=2026-10-01`))).toBe(404);
      const write = await otherAdmin
        .put(path)
        .send({ date: '2026-10-03', records: [{ studentId: w.studentA.id, status: 'ABSENT' }] });
      expect(write.status).toBe(404);
      expect(await statusOf(s.teacherA.get(path))).toBe(400); // date is required
      // A date that does not exist is refused, not shifted to March 2.
      const feb30 = await s.teacherA
        .put(path)
        .send({ date: '2026-02-30', records: [{ studentId: w.studentA.id, status: 'ABSENT' }] });
      expect([feb30.status, feb30.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(await prisma.attendance.count({ where: { date: new Date('2026-03-02') } })).toBe(0);
      expect(await prisma.attendance.count({ where: { date: new Date('2026-10-03') } })).toBe(0);
    });
  });

  it("another school's teacher cannot reach this school's data either", async () => {
    const outsider = await createUser(w.otherSchool.id, 'TEACHER');
    const theirCourse = await createCourse(w.otherSchool.id, outsider.teacherProfile!.id);
    const agent = await loginAs(outsider.email);
    for (const path of [
      `/api/v1/students/${w.studentA.id}`,
      `/api/v1/courses/${w.courseA.id}`,
      `/api/v1/assessments/${s.aA.id}/grades`,
      `/api/v1/grades/${s.gradeA.id}/history`,
      `/api/v1/enrollments?courseId=${w.courseA.id}`,
    ]) {
      expect([path, (await agent.get(path)).status]).toEqual([path, 404]);
    }
    const enrollHere = await agent
      .post('/api/v1/enrollments')
      .send({ studentId: w.studentA.id, courseId: theirCourse.id });
    expect(enrollHere.status).toBe(404); // the student belongs to another school
    expect(await prisma.enrollment.count({ where: { courseId: theirCourse.id } })).toBe(0);
    const directory = await agent.get('/api/v1/students/directory');
    expect(directory.body.data).toEqual([]);
  });
});
