/**
 * What a student receives outside the risk engine (risk-views.ts covers alerts).
 *
 * The routes a student may call return the same resources staff work with, so
 * each one picks its response shape by role here instead of trusting the UI
 * to hide fields. A student gets their own records and what the student
 * screens show, nothing more:
 *
 *   attendance     date, status and course; never the note staff record
 *   courses        the teacher's name and department; not their sign-in email
 *   school         name and time zone; not school-wide head counts
 *   class averages only when they pool enough scores that no classmate's
 *                  score can be worked out, and without the graded count
 *
 * Staff responses are unchanged: teachers and admins can already read every
 * underlying grade in their scope.
 */
import type { Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from '../types/auth.js';

const isStudent = (user: AuthUser) => user.role === 'STUDENT';

// ── Attendance ──────────────────────────────────────────────────────────────

const studentAttendanceSelect = {
  id: true,
  date: true,
  status: true,
  course: { select: { id: true, code: true, name: true } },
} satisfies Prisma.AttendanceSelect;

/** Staff also see the note recorded with the mark (for example why it was excused). */
const staffAttendanceSelect = {
  ...studentAttendanceSelect,
  note: true,
} satisfies Prisma.AttendanceSelect;

/** The note is not selected for a student, so it is never read from the database. */
export const attendanceSelectFor = (user: AuthUser) =>
  isStudent(user) ? studentAttendanceSelect : staffAttendanceSelect;

// ── Courses ─────────────────────────────────────────────────────────────────

/** A teacher's email is their sign-in name: staff get it, students get the name only. */
export function courseTeacherFor(
  user: AuthUser,
  teacher: {
    id: string;
    department: string | null;
    user: { firstName: string; lastName: string; email: string };
  },
) {
  return {
    id: teacher.id,
    department: teacher.department,
    firstName: teacher.user.firstName,
    lastName: teacher.user.lastName,
    ...(!isStudent(user) && { email: teacher.user.email }),
  };
}

// ── Class averages ──────────────────────────────────────────────────────────

/**
 * Fewest graded scores a class average must pool before a student sees it.
 * With two scores, a student who knows their own works out the other one
 * exactly; with five, the average hides any single classmate's score.
 */
export const MIN_SCORES_FOR_CLASS_AVERAGE = 5;

export function classAverageFor(
  user: AuthUser,
  average: number | null,
  gradedCount: number,
): number | null {
  if (!isStudent(user)) return average;
  return gradedCount >= MIN_SCORES_FOR_CLASS_AVERAGE ? average : null;
}

export const showsGradedCount = (user: AuthUser) => !isStudent(user);

// ── School ──────────────────────────────────────────────────────────────────

/** Head counts are for the admin settings page; no student screen uses them. */
export const showsSchoolCounts = (user: AuthUser) => !isStudent(user);
