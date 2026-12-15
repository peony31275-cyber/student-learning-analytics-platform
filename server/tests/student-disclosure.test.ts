/**
 * What students receive outside the risk engine (risk-visibility.test.ts covers alerts).
 *
 * Each route a student may call serves staff too; the response shape depends
 * on the caller's role, so these tests compare the two views of the same data.
 */
import type { Agent } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { MIN_SCORES_FOR_CLASS_AVERAGE } from '../src/services/student-views.js';
import {
  type World,
  buildWorld,
  createStudent,
  createUser,
  enroll,
  loginAs,
  resetDb,
} from './helpers/factories.js';

const STAFF_NOTE = 'STAFF-NOTE: left early, nurse visit, parents informed';

describe('Student-facing responses', () => {
  let w: World;
  let student: Agent;
  let teacherA: Agent;
  let admin: Agent;

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld();
    [student, teacherA, admin] = await Promise.all([
      loginAs(w.studentUser.email),
      loginAs(w.teacherA.email),
      loginAs(w.admin.email),
    ]);
  });

  describe('attendance', () => {
    beforeEach(async () => {
      const res = await teacherA.put(`/api/v1/courses/${w.courseA.id}/attendance`).send({
        date: '2026-10-01',
        records: [{ studentId: w.studentA.id, status: 'EXCUSED', note: STAFF_NOTE }],
      });
      expect(res.status).toBe(200);
    });

    it('a student gets their own marks without the note staff recorded', async () => {
      for (const query of ['', `?courseId=${w.courseA.id}`, '?from=2026-10-01&to=2026-10-01']) {
        const res = await student.get(`/api/v1/students/${w.studentA.id}/attendance${query}`);
        expect(res.status, query).toBe(200);
        expect(JSON.stringify(res.body), query).not.toContain('STAFF-NOTE');
        expect(res.body.data).toHaveLength(1);
        expect(Object.keys(res.body.data[0]).sort()).toEqual(['course', 'date', 'id', 'status']);
        expect(res.body.data[0]).toMatchObject({ date: '2026-10-01', status: 'EXCUSED' });
      }
    });

    it("the course's teacher and the admin still see the note", async () => {
      for (const agent of [teacherA, admin]) {
        const res = await agent.get(`/api/v1/students/${w.studentA.id}/attendance`);
        expect(res.status).toBe(200);
        expect(res.body.data[0]).toMatchObject({ status: 'EXCUSED', note: STAFF_NOTE });
      }
      const sheet = await teacherA.get(
        `/api/v1/courses/${w.courseA.id}/attendance?date=2026-10-01`,
      );
      expect(sheet.body.data.rows[0].note).toBe(STAFF_NOTE);
    });

    it('nobody outside the scope gets the record, note or not', async () => {
      const classmateUser = await createUser(w.school.id, 'STUDENT');
      const classmate = await createStudent(w.school.id, { userId: classmateUser.id });
      await enroll(classmate.id, w.courseA.id);
      const agents = [
        await loginAs(classmateUser.email),
        await loginAs(w.teacherB.email),
        await loginAs(w.otherAdmin.email),
      ];
      for (const agent of agents) {
        const res = await agent.get(`/api/v1/students/${w.studentA.id}/attendance`);
        expect(res.status).toBe(404);
        expect(JSON.stringify(res.body)).not.toContain('STAFF-NOTE');
      }
      // Students never reach the class sheet, which carries every student's note.
      const sheet = await student.get(`/api/v1/courses/${w.courseA.id}/attendance?date=2026-10-01`);
      expect(sheet.status).toBe(403);
    });
  });

  describe('courses', () => {
    it("a student sees their teacher's name and department, not the sign-in email", async () => {
      const list = await student.get('/api/v1/courses');
      const one = await student.get(`/api/v1/courses/${w.courseA.id}`);
      expect([list.status, one.status]).toEqual([200, 200]);
      expect(list.body.data).toHaveLength(1);
      for (const course of [list.body.data[0], one.body.data]) {
        expect(course.teacher).toEqual({
          id: w.teacherA.teacherProfile!.id,
          department: 'Testing',
          firstName: 'Test',
          lastName: 'TEACHER',
        });
      }
      expect(JSON.stringify([list.body, one.body])).not.toContain(w.teacherA.email);
    });

    it('staff still get the email', async () => {
      const one = await teacherA.get(`/api/v1/courses/${w.courseA.id}`);
      expect(one.body.data.teacher.email).toBe(w.teacherA.email);
      const list = await admin.get('/api/v1/courses');
      expect(
        list.body.data.map((c: { teacher: { email: string } }) => c.teacher.email).sort(),
      ).toEqual([w.teacherA.email, w.teacherB.email].sort());
    });
  });

  describe('school profile', () => {
    it('a student gets the name and time zone, not school-wide head counts', async () => {
      const res = await student.get('/api/v1/school');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.data).sort()).toEqual(['createdAt', 'id', 'name', 'timezone']);
      expect(res.body.data).toMatchObject({ id: w.school.id, name: 'Test School' });
      expect((await teacherA.get('/api/v1/school')).body.data.counts).toEqual({
        students: 2,
        teachers: 2,
        courses: 2,
      });
    });
  });

  describe('class averages', () => {
    let assessmentId: string;
    const others: string[] = [];

    /** Grades studentA (85) and the given classmates' scores through the gradebook. */
    async function grade(classmateScores: (number | 'MISSING')[]) {
      const grades = [
        { studentId: w.studentA.id, score: 85 },
        ...classmateScores.map((s, i) => ({
          studentId: others[i]!,
          ...(s === 'MISSING' ? { status: 'MISSING' } : { score: s }),
        })),
      ];
      const res = await teacherA.put(`/api/v1/assessments/${assessmentId}/grades`).send({ grades });
      expect(res.status).toBe(200);
    }

    const studentView = async () => {
      const [progress, list] = await Promise.all([
        student.get(`/api/v1/analytics/students/${w.studentA.id}/progress`),
        student.get(`/api/v1/courses/${w.courseA.id}/assessments`),
      ]);
      expect([progress.status, list.status]).toEqual([200, 200]);
      return { timeline: progress.body.data.timeline[0], assessment: list.body.data[0] };
    };

    const teacherView = async () => {
      const [progress, list] = await Promise.all([
        teacherA.get(`/api/v1/analytics/students/${w.studentA.id}/progress`),
        teacherA.get(`/api/v1/courses/${w.courseA.id}/assessments`),
      ]);
      return { timeline: progress.body.data.timeline[0], assessment: list.body.data[0] };
    };

    beforeEach(async () => {
      others.length = 0;
      for (let i = 0; i < 5; i++) {
        const s = await createStudent(w.school.id);
        await enroll(s.id, w.courseA.id);
        others.push(s.id);
      }
      const created = await teacherA
        .post(`/api/v1/courses/${w.courseA.id}/assessments`)
        .send({ title: 'Unit test', type: 'EXAM', maxScore: 100, dueDate: '2026-10-01' });
      expect(created.status).toBe(201);
      assessmentId = created.body.data.id;
    });

    it('with two scores a student would learn the other one, so they get no average', async () => {
      await grade([90]);
      const mine = await studentView();
      // 87.5 next to their own 85 would mean the classmate scored exactly 90.
      expect(mine.timeline).toMatchObject({ percent: 85, classAverage: null });
      expect(mine.assessment.averagePercent).toBeNull();
      expect(mine.assessment).not.toHaveProperty('gradedCount');

      const staff = await teacherView();
      expect(staff.timeline).toMatchObject({ percent: 85, classAverage: 87.5 });
      expect(staff.assessment).toMatchObject({ averagePercent: 87.5, gradedCount: 2 });
    });

    it(`appears for a student once ${MIN_SCORES_FOR_CLASS_AVERAGE} scores are pooled, not before`, async () => {
      expect(MIN_SCORES_FOR_CLASS_AVERAGE).toBe(5);
      await grade([90, 70, 75]); // 4 scores, average 80
      const four = await studentView();
      expect([four.timeline.classAverage, four.assessment.averagePercent]).toEqual([null, null]);
      expect((await teacherView()).timeline.classAverage).toBe(80);

      await grade([90, 70, 75, 100]); // 5 scores, average 84
      const five = await studentView();
      expect([five.timeline.classAverage, five.assessment.averagePercent]).toEqual([84, 84]);
      expect(five.assessment).not.toHaveProperty('gradedCount');
      const staff = await teacherView();
      expect([staff.timeline.classAverage, staff.assessment.gradedCount]).toEqual([84, 5]);
    });

    it('missing work has no score, so it does not count toward the five', async () => {
      await grade([90, 70, 75, 'MISSING', 'MISSING']);
      const mine = await studentView();
      expect([mine.timeline.classAverage, mine.assessment.averagePercent]).toEqual([null, null]);
      expect((await teacherView()).assessment).toMatchObject({
        averagePercent: 80,
        gradedCount: 4,
      });
    });
  });

  it('no route a student can call returns the attendance note or a teacher email', async () => {
    await teacherA.put(`/api/v1/courses/${w.courseA.id}/attendance`).send({
      date: '2026-10-01',
      records: [{ studentId: w.studentA.id, status: 'ABSENT', note: STAFF_NOTE }],
    });
    const paths = [
      '/api/v1/auth/me',
      '/api/v1/school',
      `/api/v1/students/${w.studentA.id}`,
      `/api/v1/students/${w.studentA.id}/grades`,
      `/api/v1/students/${w.studentA.id}/attendance`,
      `/api/v1/students/${w.studentA.id}/risk`,
      `/api/v1/analytics/students/${w.studentA.id}/progress`,
      '/api/v1/courses',
      `/api/v1/courses/${w.courseA.id}`,
      `/api/v1/courses/${w.courseA.id}/assessments`,
    ];
    for (const path of paths) {
      const res = await student.get(path);
      expect(res.status, path).toBe(200);
      const body = JSON.stringify(res.body);
      expect(body, path).not.toContain('STAFF-NOTE');
      expect(body, path).not.toContain(w.teacherA.email);
    }
  });
});
