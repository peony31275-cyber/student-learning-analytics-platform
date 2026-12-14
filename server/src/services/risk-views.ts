/**
 * Role-specific response shapes for risk alerts.
 *
 * Staff (an admin, or the teacher of the course) work the intervention
 * workflow, so they get the whole alert: status, acknowledgement, the private
 * intervention note and the raw metrics behind the score.
 *
 * A student only gets the explanation of their own score. The query selects
 * the student fields only, so staff data such as the note is never read from
 * the database. Each factor is then copied field by field: something added to
 * the stored factor JSON later stays private until it is added here. The
 * staff suggestion ("contact the family...") is about the student, so a
 * student gets advice written for them instead.
 */
import type { RuleKey } from '../domain/risk/config.js';
import type { RiskFactor, Severity } from '../domain/risk/engine.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { RiskLevel } from '../generated/prisma/enums.js';

// ── Staff view ──────────────────────────────────────────────────────────────

export const staffAlertSelect = {
  id: true,
  level: true,
  previousLevel: true,
  score: true,
  factors: true,
  metrics: true,
  status: true,
  computedAt: true,
  acknowledgedAt: true,
  note: true,
  student: {
    select: { id: true, studentNumber: true, firstName: true, lastName: true, gradeLevel: true },
  },
  course: { select: { id: true, code: true, name: true } },
  // Lets staff tell history (dropped or completed enrollment) from current alerts.
  enrollment: { select: { status: true } },
} satisfies Prisma.RiskAlertSelect;

// ── Student view ────────────────────────────────────────────────────────────

/** Advice addressed to the student, one per rule. */
export const STUDENT_TIPS: Record<RuleKey, string> = {
  recentPerformance:
    'Review feedback on your last few assessments and bring questions to office hours.',
  decliningTrend:
    'Your recent scores are lower than earlier in the term; talk to your teacher about what changed.',
  attendance: 'Attending every class is one of the strongest predictors of good results.',
  completion:
    'Ask your teacher whether missing work can still be submitted, and set reminders for deadlines.',
};

export const studentAlertSelect = {
  id: true,
  level: true,
  previousLevel: true,
  score: true,
  factors: true,
  computedAt: true,
  course: { select: { id: true, code: true, name: true } },
} satisfies Prisma.RiskAlertSelect;

type StudentAlertRow = Prisma.RiskAlertGetPayload<{ select: typeof studentAlertSelect }>;

export interface StudentRiskFactorView {
  rule: RuleKey;
  severity: Severity;
  points: number;
  value: number;
  threshold: number;
  message: string;
  /** Advice for the student (never the staff suggestion). */
  suggestion: string;
}

export interface StudentRiskAlertView {
  id: string;
  level: RiskLevel;
  previousLevel: RiskLevel | null;
  score: number;
  computedAt: Date;
  course: { id: string; code: string; name: string };
  factors: StudentRiskFactorView[];
}

const isRuleKey = (rule: unknown): rule is RuleKey =>
  typeof rule === 'string' && Object.hasOwn(STUDENT_TIPS, rule);

function toStudentFactor(stored: unknown): StudentRiskFactorView | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const f = stored as Partial<RiskFactor>;
  if (!isRuleKey(f.rule)) return null;
  return {
    rule: f.rule,
    severity: f.severity === 'CRITICAL' ? 'CRITICAL' : 'WARNING',
    points: Number(f.points ?? 0),
    value: Number(f.value ?? 0),
    threshold: Number(f.threshold ?? 0),
    message: String(f.message ?? ''),
    suggestion: STUDENT_TIPS[f.rule],
  };
}

export function toStudentRiskView(row: StudentAlertRow): StudentRiskAlertView {
  const stored: unknown[] = Array.isArray(row.factors) ? row.factors : [];
  return {
    id: row.id,
    level: row.level,
    previousLevel: row.previousLevel,
    score: row.score,
    computedAt: row.computedAt,
    course: { id: row.course.id, code: row.course.code, name: row.course.name },
    factors: stored.map(toStudentFactor).filter((f): f is StudentRiskFactorView => f !== null),
  };
}
