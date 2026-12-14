/**
 * Public demo protection (DEMO_MODE), with the mode on and off.
 *
 * The env module is replaced by one mutable object, so a test can switch the
 * mode the same way a deployment would: by configuration, not code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as EnvModule from '../src/config/env.js';
import { prisma } from '../src/lib/prisma.js';
import {
  PASSWORD,
  app,
  createCourse,
  createSchool,
  createStudent,
  createUser,
  enroll,
  loginAs,
  resetDb,
} from './helpers/factories.js';
import request from 'supertest';

vi.mock('../src/config/env.js', async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return {
    ...actual,
    env: {
      ...actual.env,
      DEMO_MODE: true,
      DEMO_PROTECTED_EMAILS: [
        'demo-admin@test.edu',
        'demo-teacher@test.edu',
        'demo-student@test.edu',
      ],
    },
  };
});
const env = EnvModule.env;

const NEW_PASSWORD = 'Changed456';

async function buildDemo() {
  const school = await createSchool('Demo School');
  const admin = await createUser(school.id, 'ADMIN', { email: 'demo-admin@test.edu' });
  const teacher = await createUser(school.id, 'TEACHER', { email: 'demo-teacher@test.edu' });
  const studentUser = await createUser(school.id, 'STUDENT', { email: 'demo-student@test.edu' });
  // Created by a visitor: not on the protected list.
  const visitor = await createUser(school.id, 'TEACHER', { email: 'visitor@test.edu' });

  const course = await createCourse(school.id, teacher.teacherProfile!.id);
  const student = await createStudent(school.id, { userId: studentUser.id });
  await enroll(student.id, course.id);
  const assessment = await prisma.assessment.create({
    data: {
      courseId: course.id,
      title: 'Seeded quiz',
      type: 'QUIZ',
      maxScore: 100,
      dueDate: new Date(Date.UTC(2026, 8, 7)),
    },
  });
  await prisma.grade.create({
    data: { assessmentId: assessment.id, studentId: student.id, score: 72 },
  });
  return { school, admin, teacher, studentUser, visitor, course, student, assessment };
}
type Demo = Awaited<ReturnType<typeof buildDemo>>;

const changePassword = (agent: ReturnType<typeof request.agent>) =>
  agent
    .patch('/api/v1/auth/password')
    .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

describe('demo mode on', () => {
  let d: Demo;
  beforeEach(async () => {
    env.DEMO_MODE = true;
    await resetDb();
    d = await buildDemo();
  });

  describe('shared demo accounts', () => {
    it('cannot have their password changed, and the published password keeps working', async () => {
      for (const email of [
        'demo-admin@test.edu',
        'demo-teacher@test.edu',
        'demo-student@test.edu',
      ]) {
        const res = await changePassword(await loginAs(email));
        expect(res.status, email).toBe(403);
        expect(res.body.error.code).toBe('DEMO_RESTRICTED');
        expect(res.body.error.message).toMatch(/public demo/);
        await loginAs(email, PASSWORD); // throws if the password had changed
      }
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: d.teacher.id } })).tokenVersion,
      ).toBe(0);
    });

    it('cannot be signed out everywhere, which would end other visitors’ sessions', async () => {
      const otherVisitor = await loginAs('demo-teacher@test.edu');
      const res = await (await loginAs('demo-teacher@test.edu')).post('/api/v1/auth/logout-all');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('DEMO_RESTRICTED');
      expect((await otherVisitor.get('/api/v1/auth/me')).status).toBe(200);
    });

    it('can still sign out of the current browser', async () => {
      const agent = await loginAs('demo-student@test.edu');
      expect((await agent.post('/api/v1/auth/logout')).status).toBe(204);
      expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
    });

    it('cannot be disabled by the admin, but can still be edited and re-enabled', async () => {
      const admin = await loginAs('demo-admin@test.edu');
      const disable = await admin.patch(`/api/v1/users/${d.teacher.id}`).send({ isActive: false });
      expect(disable.status).toBe(403);
      expect(disable.body.error.code).toBe('DEMO_RESTRICTED');
      expect((await prisma.user.findUniqueOrThrow({ where: { id: d.teacher.id } })).isActive).toBe(
        true,
      );

      const rename = await admin
        .patch(`/api/v1/users/${d.teacher.id}`)
        .send({ lastName: 'Rivera' });
      expect(rename.status).toBe(200);
      expect(rename.body.data).toMatchObject({ lastName: 'Rivera', demoProtected: true });

      // An account disabled before demo mode was switched on can be repaired.
      await prisma.user.update({ where: { id: d.studentUser.id }, data: { isActive: false } });
      const enable = await admin
        .patch(`/api/v1/users/${d.studentUser.id}`)
        .send({ isActive: true });
      expect(enable.status).toBe(200);
    });

    it('tell the UI they are protected without revealing the protected list', async () => {
      const me = await (await loginAs('demo-teacher@test.edu')).get('/api/v1/auth/me');
      expect(me.body.data.user.demo).toEqual({ enabled: true, protectedAccount: true });
      expect(JSON.stringify(me.body)).not.toMatch(/demo-admin|demo-student/);

      const users = await (await loginAs('demo-admin@test.edu')).get('/api/v1/users');
      const flags = Object.fromEntries(
        users.body.data.map((u: { email: string; demoProtected: boolean }) => [
          u.email,
          u.demoProtected,
        ]),
      );
      expect(flags).toEqual({
        'demo-admin@test.edu': true,
        'demo-teacher@test.edu': true,
        'demo-student@test.edu': true,
        'visitor@test.edu': false,
      });
    });
  });

  describe('accounts visitors create', () => {
    it('keep full control of their password and sessions', async () => {
      const me = await (await loginAs('visitor@test.edu')).get('/api/v1/auth/me');
      expect(me.body.data.user.demo).toEqual({ enabled: true, protectedAccount: false });

      expect((await changePassword(await loginAs('visitor@test.edu'))).status).toBe(204);
      const agent = await loginAs('visitor@test.edu', NEW_PASSWORD);
      expect((await agent.post('/api/v1/auth/logout-all')).status).toBe(204);
    });

    it('can be disabled by the admin', async () => {
      const admin = await loginAs('demo-admin@test.edu');
      const res = await admin.patch(`/api/v1/users/${d.visitor.id}`).send({ isActive: false });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ isActive: false, demoProtected: false });
    });
  });

  describe('school-wide settings', () => {
    it('cannot be changed, but can be read', async () => {
      const admin = await loginAs('demo-admin@test.edu');
      const school = await admin.patch('/api/v1/school').send({ name: 'Renamed School' });
      expect(school.status).toBe(403);
      expect(school.body.error.code).toBe('DEMO_RESTRICTED');
      expect((await prisma.school.findUniqueOrThrow({ where: { id: d.school.id } })).name).toBe(
        'Demo School',
      );

      const current = await admin.get('/api/v1/settings/risk');
      expect(current.status).toBe(200);
      const config = { ...current.body.data, levels: { medium: 5, high: 10 } };
      const risk = await admin.put('/api/v1/settings/risk').send(config);
      expect(risk.status).toBe(403);
      expect(risk.body.error.code).toBe('DEMO_RESTRICTED');
      expect(
        (await prisma.school.findUniqueOrThrow({ where: { id: d.school.id } })).riskConfig,
      ).toBeNull();
      expect((await admin.get('/api/v1/school')).status).toBe(200);
    });

    it('still answers role errors before demo errors', async () => {
      const teacher = await loginAs('demo-teacher@test.edu');
      const res = await teacher.patch('/api/v1/school').send({ name: 'Renamed School' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect((await request(app).patch('/api/v1/school').send({ name: 'X' })).status).toBe(401);
    });
  });

  describe('deletes', () => {
    it('refuse a course that holds student data and keep all of it', async () => {
      const admin = await loginAs('demo-admin@test.edu');
      const res = await admin.delete(`/api/v1/courses/${d.course.id}`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('DEMO_RESTRICTED');
      expect(res.body.error.message).toMatch(/Only empty courses/);
      expect(await prisma.course.count({ where: { id: d.course.id } })).toBe(1);
      expect(await prisma.enrollment.count({ where: { courseId: d.course.id } })).toBe(1);
      expect(await prisma.grade.count({ where: { assessmentId: d.assessment.id } })).toBe(1);
    });

    it('allow an empty course a visitor just created', async () => {
      const admin = await loginAs('demo-admin@test.edu');
      const created = await admin.post('/api/v1/courses').send({
        code: 'TMP-101',
        name: 'Temporary course',
        term: '2026-Fall',
        teacherId: d.visitor.teacherProfile!.id,
      });
      expect(created.status).toBe(201);
      expect((await admin.delete(`/api/v1/courses/${created.body.data.id}`)).status).toBe(204);
      expect(await prisma.course.count({ where: { id: created.body.data.id } })).toBe(0);
    });

    it('refuse a graded assessment but allow an ungraded one', async () => {
      const teacher = await loginAs('demo-teacher@test.edu');
      const graded = await teacher.delete(`/api/v1/assessments/${d.assessment.id}`);
      expect(graded.status).toBe(403);
      expect(graded.body.error.message).toMatch(/Only empty assessments/);
      expect(await prisma.grade.count({ where: { assessmentId: d.assessment.id } })).toBe(1);

      const created = await teacher
        .post(`/api/v1/courses/${d.course.id}/assessments`)
        .send({ title: 'Draft', type: 'QUIZ', maxScore: 10, dueDate: '2026-10-01' });
      expect(created.status).toBe(201);
      expect((await teacher.delete(`/api/v1/assessments/${created.body.data.id}`)).status).toBe(
        204,
      );
    });

    it('still check access before the demo rule', async () => {
      const visitor = await loginAs('visitor@test.edu');
      // Not the visitor's course: 404, exactly as without demo mode.
      expect((await visitor.delete(`/api/v1/assessments/${d.assessment.id}`)).status).toBe(404);
    });
  });

  it('leaves the everyday workflows writable', async () => {
    const teacher = await loginAs('demo-teacher@test.edu');
    const grades = await teacher
      .put(`/api/v1/assessments/${d.assessment.id}/grades`)
      .send({ grades: [{ studentId: d.student.id, score: 64 }], reason: 'Regrade' });
    expect(grades.status).toBe(200);

    const attendance = await teacher.put(`/api/v1/courses/${d.course.id}/attendance`).send({
      date: '2026-09-08',
      records: [{ studentId: d.student.id, status: 'ABSENT' }],
    });
    expect(attendance.status).toBe(200);

    expect((await teacher.post('/api/v1/risk-alerts/recalculate').send({})).status).toBe(200);
    const alert = await prisma.riskAlert.findFirstOrThrow({ where: { studentId: d.student.id } });
    const followUp = await teacher
      .patch(`/api/v1/risk-alerts/${alert.id}`)
      .send({ status: 'ACKNOWLEDGED', note: 'Called home' });
    expect(followUp.status).toBe(200);

    const created = await teacher.post('/api/v1/students').send({
      studentNumber: 'DEMO-1',
      firstName: 'New',
      lastName: 'Student',
      gradeLevel: 9,
      courseIds: [d.course.id],
    });
    expect(created.status).toBe(201);

    const enrollment = await prisma.enrollment.findFirstOrThrow({
      where: { studentId: d.student.id, courseId: d.course.id },
    });
    const drop = await teacher
      .patch(`/api/v1/enrollments/${enrollment.id}`)
      .send({ status: 'DROPPED' });
    expect(drop.status).toBe(200);
    const back = await teacher
      .patch(`/api/v1/enrollments/${enrollment.id}`)
      .send({ status: 'ACTIVE' });
    expect(back.status).toBe(200);
  });
});

describe('demo mode off', () => {
  let d: Demo;
  beforeEach(async () => {
    env.DEMO_MODE = false;
    await resetDb();
    d = await buildDemo();
  });
  afterEach(() => {
    env.DEMO_MODE = true;
  });

  it('reports no demo restrictions, even for accounts on the list', async () => {
    const me = await (await loginAs('demo-teacher@test.edu')).get('/api/v1/auth/me');
    expect(me.body.data.user.demo).toEqual({ enabled: false, protectedAccount: false });
    const users = await (await loginAs('demo-admin@test.edu')).get('/api/v1/users');
    expect(users.body.data.every((u: { demoProtected: boolean }) => !u.demoProtected)).toBe(true);
  });

  it('lets any account change its password and sign out everywhere', async () => {
    expect((await changePassword(await loginAs('demo-teacher@test.edu'))).status).toBe(204);
    const agent = await loginAs('demo-teacher@test.edu', NEW_PASSWORD);
    expect((await agent.post('/api/v1/auth/logout-all')).status).toBe(204);
  });

  it('lets the admin disable any other account and edit school settings', async () => {
    const admin = await loginAs('demo-admin@test.edu');
    expect(
      (await admin.patch(`/api/v1/users/${d.teacher.id}`).send({ isActive: false })).status,
    ).toBe(200);
    expect((await admin.patch('/api/v1/school').send({ name: 'Renamed School' })).status).toBe(200);
    const current = (await admin.get('/api/v1/settings/risk')).body.data;
    const res = await admin.put('/api/v1/settings/risk').send({ ...current, recentWindow: 2 });
    expect(res.status).toBe(200);
  });

  it('deletes graded assessments and courses with their data', async () => {
    const teacher = await loginAs('demo-teacher@test.edu');
    expect((await teacher.delete(`/api/v1/assessments/${d.assessment.id}`)).status).toBe(204);
    expect(await prisma.grade.count()).toBe(0);

    const admin = await loginAs('demo-admin@test.edu');
    expect((await admin.delete(`/api/v1/courses/${d.course.id}`)).status).toBe(204);
    expect(await prisma.enrollment.count({ where: { courseId: d.course.id } })).toBe(0);
  });
});
