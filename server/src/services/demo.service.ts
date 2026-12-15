/**
 * Public demo protection.
 *
 * The live demo publishes shared logins, so any visitor can act as the admin,
 * a teacher or a student. With DEMO_MODE on, the server refuses only what
 * would spoil the demo for the next visitor:
 *
 *  1. Locking others out of a shared account: changing its password, signing
 *     it out everywhere, or deactivating it. The accounts are the ones listed
 *     in DEMO_PROTECTED_EMAILS.
 *  2. Deletes that would cascade away recorded student data: a course that
 *     still has enrollments, assessments or attendance, or an assessment that
 *     has grades. Empty records a visitor just created can still be deleted.
 *  3. School-wide settings: the school profile and the early-warning thresholds.
 *     Saving thresholds re-scores every alert in the school, which would reset
 *     the alert statuses for everyone.
 *
 * Everything else stays writable (grading, attendance, alert follow-up, adding
 * students, courses, assessments and users, enrollment changes), because those
 * workflows are what the demo is for and each can be undone in the UI.
 *
 * With DEMO_MODE off every check here is a no-op.
 */
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export const DEMO_RESTRICTED = 'DEMO_RESTRICTED';

const restricted = (message: string) =>
  new AppError(403, DEMO_RESTRICTED, `${message} This is disabled in the public demo.`);

export function isDemoMode(): boolean {
  return env.DEMO_MODE;
}

/** True only in demo mode, for an account listed in DEMO_PROTECTED_EMAILS. */
export function isProtectedDemoAccount(email: string): boolean {
  return env.DEMO_MODE && env.DEMO_PROTECTED_EMAILS.includes(email.trim().toLowerCase());
}

/** What the UI needs to know to explain restrictions (never the protected list itself). */
export function demoInfo(email: string) {
  return { enabled: isDemoMode(), protectedAccount: isProtectedDemoAccount(email) };
}

type CredentialAction = 'change-password' | 'logout-all' | 'deactivate';
const CREDENTIAL_MESSAGES: Record<CredentialAction, string> = {
  'change-password': 'The password of a shared demo account cannot be changed.',
  'logout-all': 'Signing a shared demo account out everywhere would sign out other visitors.',
  deactivate: 'Shared demo accounts cannot be disabled.',
};

/** Refuses actions that would lock other visitors out of a shared demo account. */
export function assertAccountNotProtected(email: string, action: CredentialAction) {
  if (isProtectedDemoAccount(email)) throw restricted(CREDENTIAL_MESSAGES[action]);
}

/** Refuses changes to school-wide settings. */
export function assertSchoolSettingsEditable(what: 'school profile' | 'early-warning settings') {
  if (isDemoMode()) throw restricted(`Changing the ${what} affects every visitor.`);
}

/**
 * Message for a delete refused because the record still holds student data. The
 * caller decides atomically whether it does (see deleteCourse/deleteAssessment).
 */
export const demoDeleteRefused = (what: string) =>
  restricted(`Only empty ${what}s can be deleted: this one holds student data.`);
