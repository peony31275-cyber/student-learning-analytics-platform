/**
 * Which enrollments the early-warning engine evaluates, and which risk alerts count.
 *
 * An alert is current while its enrollment is ACTIVE and its student is ACTIVE.
 * That is decided when alerts are read (lists, dashboards, student pages), not by
 * cleaning rows up after each change. A dropped enrollment or a graduated student
 * therefore stops counting the moment the change commits, even if the
 * recalculation that follows it fails or runs concurrently.
 *
 * The alert row itself is kept, with the staff note and status, as history
 * (GET /risk-alerts?includeInactive=true). It counts again when the student is
 * re-enrolled or reactivated, which also triggers a fresh evaluation. Deleting the
 * enrollment (only by deleting the course or the student) deletes the alert
 * through the composite foreign key.
 */
import type { Prisma } from '../generated/prisma/client.js';

/** Enrollments that are evaluated and whose alerts count. */
export const evaluatedEnrollment = {
  status: 'ACTIVE',
  student: { status: 'ACTIVE' },
} satisfies Prisma.EnrollmentWhereInput;

/** Risk alerts that count: compose into every alert query that feeds a list or a number. */
export const currentAlert = {
  enrollment: evaluatedEnrollment,
} satisfies Prisma.RiskAlertWhereInput;
