/**
 * Early-warning orchestration: load data in bulk, run the pure engine,
 * persist one RiskAlert per enrollment.
 *
 * Reads per course are constant (enrollments, grades, attendance and the
 * existing alerts, each loaded in one query) no matter how many students are
 * enrolled, which avoids the N+1 pattern of evaluating students one at a time.
 * Each course is re-scored in one transaction (see recalculateCourse).
 */
import { type RiskConfig, resolveRiskConfig, riskConfigSchema } from '../domain/risk/config.js';
import { type RiskEvaluation, evaluateRisk } from '../domain/risk/engine.js';
import {
  type AttendanceStatusLike,
  type GradePoint,
  type RiskMetrics,
  computeMetrics,
} from '../domain/risk/metrics.js';
import type { AlertStatus, RiskLevel } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { logger } from '../lib/logger.js';
import { type Db, prisma } from '../lib/prisma.js';
import type { AuthUser } from '../types/auth.js';
import { notFound } from '../utils/errors.js';
import { type Pagination, buildPage, toSkipTake } from '../utils/pagination.js';
import { assertCourseAccess, assertStudentAccess, courseScope } from './access.service.js';
import { assertSchoolSettingsEditable } from './demo.service.js';
import { RISK_ORDER, levelsAtLeast } from './risk-level.js';
import { currentAlert, evaluatedEnrollment } from './risk-scope.js';
import { staffAlertSelect, studentAlertSelect, toStudentRiskView } from './risk-views.js';

// ── Configuration ───────────────────────────────────────────────────────────

export async function getRiskConfig(schoolId: string): Promise<RiskConfig> {
  const school = await prisma.school.findUniqueOrThrow({
    where: { id: schoolId },
    select: { riskConfig: true },
  });
  return resolveRiskConfig(school.riskConfig);
}

export async function updateRiskConfig(user: AuthUser, input: unknown) {
  assertSchoolSettingsEditable('early-warning settings');
  const config = riskConfigSchema.parse(input);
  await prisma.school.update({ where: { id: user.schoolId }, data: { riskConfig: config } });
  // New thresholds apply to everyone immediately.
  const summary = await recalculateForSchool(user.schoolId);
  return { config, recalculation: summary };
}

// ── Evaluation ──────────────────────────────────────────────────────────────

export interface EnrollmentEvaluation extends RiskEvaluation {
  studentId: string;
  courseId: string;
  metrics: RiskMetrics;
}

/**
 * Evaluates the active enrollments of a course (optionally a subset of students).
 * Students who are no longer ACTIVE are not evaluated (see risk-scope.ts).
 */
export async function evaluateCourse(
  courseId: string,
  config: RiskConfig,
  studentIds?: string[],
  db: Db = prisma,
) {
  const studentFilter = studentIds ? { studentId: { in: studentIds } } : {};
  // Sequential on purpose: inside a transaction all three share one connection.
  const enrollments = await db.enrollment.findMany({
    where: { courseId, ...evaluatedEnrollment, ...studentFilter },
    select: { studentId: true },
  });
  const grades = await db.grade.findMany({
    where: { assessment: { courseId }, ...studentFilter },
    select: {
      studentId: true,
      score: true,
      status: true,
      assessment: { select: { maxScore: true, weight: true, dueDate: true } },
    },
  });
  const attendance = await db.attendance.findMany({
    where: { courseId, ...studentFilter },
    select: { studentId: true, status: true },
  });

  const gradesByStudent = new Map<string, GradePoint[]>();
  for (const g of grades) {
    const max = Number(g.assessment.maxScore);
    const list = gradesByStudent.get(g.studentId) ?? [];
    list.push({
      percent: g.score === null ? null : (Number(g.score) / max) * 100,
      status: g.status,
      weight: Number(g.assessment.weight),
      dueDate: g.assessment.dueDate,
    });
    gradesByStudent.set(g.studentId, list);
  }
  const attendanceByStudent = new Map<string, AttendanceStatusLike[]>();
  for (const a of attendance) {
    const list = attendanceByStudent.get(a.studentId) ?? [];
    list.push(a.status);
    attendanceByStudent.set(a.studentId, list);
  }

  return enrollments.map(({ studentId }): EnrollmentEvaluation => {
    const metrics = computeMetrics(
      gradesByStudent.get(studentId) ?? [],
      attendanceByStudent.get(studentId) ?? [],
      config.recentWindow,
    );
    return { studentId, courseId, metrics, ...evaluateRisk(metrics, config) };
  });
}

/**
 * Alert lifecycle on recalculation:
 *  - LOW risk is auto-resolved (nothing to act on)
 *  - a new alert, or an escalation (e.g. MEDIUM to HIGH), is (re)opened
 *  - otherwise the teacher's status (ACKNOWLEDGED/RESOLVED) is preserved
 */
export function nextStatus(
  prev: { level: RiskLevel; status: AlertStatus } | undefined,
  level: RiskLevel,
): AlertStatus {
  if (level === 'LOW') return 'RESOLVED';
  if (!prev || RISK_ORDER[level] > RISK_ORDER[prev.level]) return 'OPEN';
  return prev.status === 'RESOLVED' ? 'OPEN' : prev.status;
}

/** Writes the evaluations of one course. Runs inside recalculateCourse's transaction. */
async function persist(tx: Db, courseId: string, evaluations: EnrollmentEvaluation[]) {
  if (evaluations.length === 0) return;
  // Same order for locks and writes, so two writers can never deadlock.
  const ordered = [...evaluations].sort((a, b) => a.studentId.localeCompare(b.studentId));
  const studentIds = ordered.map((e) => e.studentId);
  // FOR UPDATE: a teacher acknowledging an alert right now either commits first
  // (and we read their status) or waits for us (and their change lands on top).
  // Reading without the lock let a recalculation overwrite the acknowledgement.
  const existing = await tx.$queryRaw<
    { studentId: string; level: RiskLevel; status: AlertStatus }[]
  >`
    SELECT "studentId", level::text AS level, status::text AS status
    FROM risk_alerts
    WHERE "courseId" = ${courseId}::uuid AND "studentId" = ANY(${studentIds}::uuid[])
    ORDER BY "studentId"
    FOR UPDATE`;
  const prevByStudent = new Map(existing.map((a) => [a.studentId, a]));
  const now = new Date();

  for (const e of ordered) {
    const prev = prevByStudent.get(e.studentId);
    const status = nextStatus(prev, e.level);
    const reopened = status === 'OPEN' && prev?.status !== 'OPEN';
    const data = {
      level: e.level,
      score: e.score,
      factors: e.factors as unknown as Prisma.InputJsonValue,
      metrics: { ...e.metrics, skipped: e.skipped } as unknown as Prisma.InputJsonValue,
      status,
      computedAt: now,
    };
    // One row per (student, course): the unique key makes this an atomic insert-or-update.
    await tx.riskAlert.upsert({
      where: { studentId_courseId: { studentId: e.studentId, courseId: e.courseId } },
      create: { studentId: e.studentId, courseId: e.courseId, ...data },
      update: {
        ...data,
        previousLevel: prev?.level ?? null,
        ...(reopened && { acknowledgedAt: null, acknowledgedById: null }),
      },
    });
  }
}

/**
 * Re-scores one course (or some of its students) in a single transaction.
 *
 * The transaction-scoped advisory lock serializes recalculations of the same
 * course. Each one reads the grades and attendance only after it holds the lock,
 * so the recalculation that finishes last always worked from the latest
 * committed data: an older evaluation can no longer overwrite a newer one.
 */
async function recalculateCourse(courseId: string, config: RiskConfig, studentIds?: string[]) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${courseId}, 0))`;
      const evaluations = await evaluateCourse(courseId, config, studentIds, tx);
      await persist(tx, courseId, evaluations);
      return evaluations;
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

export interface RecalculationSummary {
  courses: number;
  evaluated: number;
  byLevel: Record<RiskLevel, number>;
  durationMs: number;
}

/**
 * Full recalculation, one transaction per course. Alerts of dropped enrollments
 * or inactive students are not deleted: they stop counting at read time and are
 * kept as history (see risk-scope.ts).
 */
async function recalculateCourses(
  courseIds: string[],
  config: RiskConfig,
): Promise<RecalculationSummary> {
  const started = Date.now();
  const byLevel: Record<RiskLevel, number> = { LOW: 0, MEDIUM: 0, HIGH: 0 };
  let evaluated = 0;
  for (const courseId of courseIds) {
    const evaluations = await recalculateCourse(courseId, config);
    evaluated += evaluations.length;
    for (const e of evaluations) byLevel[e.level]++;
  }
  return { courses: courseIds.length, evaluated, byLevel, durationMs: Date.now() - started };
}

export async function recalculateForSchool(schoolId: string) {
  const config = await getRiskConfig(schoolId);
  const courses = await prisma.course.findMany({ where: { schoolId }, select: { id: true } });
  return recalculateCourses(
    courses.map((c) => c.id),
    config,
  );
}

/** Manual recalculation endpoint: teachers recalculate their courses, admins the whole school. */
export async function recalculate(user: AuthUser, courseId?: string) {
  if (courseId) await assertCourseAccess(prisma, user, courseId, { manage: true });
  const courses = await prisma.course.findMany({
    where: { AND: [courseScope(user), courseId ? { id: courseId } : {}] },
    select: { id: true },
  });
  return recalculateCourses(
    courses.map((c) => c.id),
    await getRiskConfig(user.schoolId),
  );
}

/**
 * Incremental recalculation after grades, attendance or enrollments change,
 * limited to the affected students. This is best effort: it runs after the write
 * that triggered it has committed, so a failure is logged, not thrown, and the
 * write is not reported as failed. The alert keeps its previous score until the
 * next successful recalculation (any later write, a manual recalculation, or a
 * saved configuration). Which alerts count never depends on this step.
 */
export async function onPerformanceDataChanged(
  courseId: string,
  studentIds?: string[],
): Promise<void> {
  try {
    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: { schoolId: true },
    });
    if (!course) return;
    const config = await getRiskConfig(course.schoolId);
    await recalculateCourse(courseId, config, studentIds);
  } catch (err) {
    logger.error({ err, courseId }, 'Risk recalculation failed');
  }
}

/** A student became eligible again (reactivated): re-score each of their active enrollments. */
export async function onStudentReactivated(studentId: string): Promise<void> {
  const enrollments = await prisma.enrollment.findMany({
    where: { studentId, status: 'ACTIVE' },
    select: { courseId: true },
  });
  for (const { courseId } of enrollments) await onPerformanceDataChanged(courseId, [studentId]);
}

// ── Alert queries ───────────────────────────────────────────────────────────

export async function listAlerts(
  user: AuthUser,
  q: Pagination & {
    level?: RiskLevel;
    minLevel?: RiskLevel;
    status?: AlertStatus;
    courseId?: string;
    studentId?: string;
    /** Also list history: alerts of dropped enrollments or inactive students. */
    includeInactive?: boolean;
  },
) {
  const where: Prisma.RiskAlertWhereInput = {
    ...(q.includeInactive ? {} : currentAlert),
    course: courseScope(user),
    courseId: q.courseId,
    studentId: q.studentId,
    status: q.status,
    level: q.level ?? (q.minLevel ? { in: levelsAtLeast(q.minLevel) } : undefined),
  };
  // Not a batch transaction: Prisma loads the composite-key `enrollment` relation with a
  // second query, which inside a transaction would overlap on one connection (pg deprecates that).
  const [items, total] = await Promise.all([
    prisma.riskAlert.findMany({
      where,
      select: staffAlertSelect,
      orderBy: [{ score: 'desc' }, { computedAt: 'desc' }],
      ...toSkipTake(q),
    }),
    prisma.riskAlert.count({ where }),
  ]);
  return buildPage(items, total, q);
}

export async function getAlert(user: AuthUser, id: string) {
  const alert = await prisma.riskAlert.findFirst({
    where: { id, course: courseScope(user) },
    select: staffAlertSelect,
  });
  if (!alert) throw notFound('Risk alert');
  return alert;
}

export async function updateAlert(
  user: AuthUser,
  id: string,
  input: { status: AlertStatus; note?: string | null },
) {
  const alert = await getAlert(user, id);
  await assertCourseAccess(prisma, user, alert.course.id, { manage: true });
  await prisma.riskAlert.update({
    where: { id },
    data: {
      status: input.status,
      note: input.note === undefined ? undefined : input.note,
      acknowledgedAt: input.status === 'OPEN' ? null : new Date(),
      acknowledgedById: input.status === 'OPEN' ? null : user.id,
    },
    select: { id: true },
  });
  // Read back separately: an update that selects the composite-key `enrollment`
  // relation reads it inside Prisma's implicit transaction with overlapping queries.
  return getAlert(user, id);
}

/**
 * The risk alerts of one student, shaped for the caller: staff get the full
 * alert, a student gets only the explanation of their own score (see risk-views.ts).
 */
export async function getStudentRisk(user: AuthUser, studentId: string) {
  await assertStudentAccess(prisma, user, studentId);
  const where = { studentId, course: courseScope(user), ...currentAlert };
  const orderBy = { score: 'desc' } as const;
  if (user.role === 'STUDENT') {
    const rows = await prisma.riskAlert.findMany({ where, select: studentAlertSelect, orderBy });
    return rows.map(toStudentRiskView);
  }
  return prisma.riskAlert.findMany({ where, select: staffAlertSelect, orderBy });
}
