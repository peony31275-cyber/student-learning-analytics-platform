# Development log

A factual record of how the project was built and verified. Every number here was produced by
an actual command run on the development machine (Windows 10, Node 24.14, npm 11.9). Nothing is
estimated or extrapolated. There are no user or traffic numbers because the app has none yet.

## Environment and version decisions (2026-11-05)

- No Docker or system PostgreSQL available → `embedded-postgres` (real PostgreSQL 18 binaries
  from npm) for local development (port 5433) and for isolated integration tests (port 5434).
  Production uses Neon. Both are plain PostgreSQL, so the migrations are identical.
- Chose **Prisma 7.10.1** over the 8.0 release candidate (not stable yet), and **TypeScript 6.0.3**
  over 7.0 (typescript-eslint supports `<6.1`).
- `npm audit` reports one moderate advisory (`minimatch` ReDoS) that only affects ESLint dev
  tooling. Production dependencies are not affected; npm's suggested fix would downgrade ESLint,
  so it was not applied.

## Milestones

Commit IDs are those on `main`. An earlier rewrite of the commit metadata gave every commit a new ID
without changing any file, so the IDs in older copies of this log no longer resolve.

| Milestone                                                                  | Commit                          | Verified by                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| M0–M2 scaffold, schema, migrations, seed, auth                             | `c3e85c6`                       | `prisma validate`, migration applied, seed run twice with identical output, 19 auth integration tests |
| M3 core API                                                                | `7374894`                       | 50 tests (+31)                                                                                        |
| M5 early-warning engine                                                    | `5687135`                       | 20 unit tests, all passing on the first run                                                           |
| M4 analytics API                                                           | `7c14de7`                       | 83 tests; live `curl` checks against seeded data                                                      |
| M6 frontend                                                                | `6cdeaf2`                       | typecheck, lint, production build, headless-browser screenshots, 8 RTL tests                          |
| M7 hardening + CI                                                          | `2d4e65b`                       | coverage run, format/lint/typecheck clean                                                             |
| M8 deployment config + docs                                                | `bf4af5e`                       | production build served by Express, browser test against it                                           |
| Fixes: sign-out, sidebar, rate limiting                                    | `358e32c`, `95d5468`, `6e56a2d` | regression tests for each (bugs 7–9 below); every commit checked out and tested on its own            |
| Account security: activation invites, first-login password change          | `9f07dde`                       | 39 new server tests, 14 new web tests, browser scenarios A–C (section below)                          |
| Neon isolation, destructive-script guards; Render + Neon live demo         | `d9b8a74`, `7744005`            | live demo URL published in the README (2026-11-06); the deployment checks were not recorded here      |
| Hardening: student data shape, demo mode, risk consistency, API tests, E2E | branch `hardening/audit-fixes`  | section "Hardening" below                                                                             |

## Measured results

The figures in this section were measured on 2026-11-05, before the hardening work; the current ones
are in the "Hardening" section.

**Seed** (`npm run db:seed -w server`): 1 school, 9 users, 60 students, 6 courses,
180 enrollments, 48 assessments, 1,440 grades, 3,240 attendance records. The risk engine then
evaluated 180 enrollments in 349 ms on a local database: 139 LOW, 15 MEDIUM, 26 HIGH.

**Tests** (`npm test`):

```
server  Test Files 10 passed (10)   Tests 126 passed (126)
web     Test Files 4 passed (4)    Tests 33 passed (33)
```

**Server coverage** (`npm run test:coverage -w server`, after the account-security work):
statements 90.75% (972/1071), branches 75.91% (435/573), functions 93.69% (312/333), lines 92.61%
(865/934). `src/domain/risk`: 99.10% statements, 100% lines. New security code:
`activation.service` 95.3% statements / 92% branches; `auth.service`, `lib/tokens`, `config/env` and
`authenticate` 100%.

**Production build** (`npm run build`): web entry chunk 364.6 kB (113.2 kB gzip); Recharts split
into a lazy chunk of 385.0 kB (110.7 kB gzip), so the login page does not load it.

**Production smoke test** (`NODE_ENV=production node server/dist/server.js` serving `web/dist`):
`/api/health` 200; SPA deep links 200; login cookie `HttpOnly; Secure; SameSite=Lax`; Helmet CSP
and HSTS headers present. Headless Edge (Playwright) logged in as a teacher, rendered 5 charts
with 0 console errors under the CSP, recorded attendance, reloaded and confirmed it persisted.

## Bugs found and fixed during development

1. **Test DB migrations ran against the wrong database.** Vitest's `test.env` is only injected
   into worker processes, not `globalSetup`, so `prisma migrate deploy` picked up `.env`.
   Fixed by sharing the test URL through `tests/test-env.ts` and passing it explicitly.
2. **Prisma nested-write error in the seed.** A scalar FK (`schoolId`) can't be combined with a
   nested relation `create`. Fixed by creating the user first and linking with `userId`.
3. **Data-scoping bug in the student list (found through UI review).** A teacher's student list showed
   risk levels computed from _other teachers'_ courses, and the risk filter matched them. Fixed
   by scoping the nested `riskAlerts`/`_count` selections with `courseScope(user)` and matching
   the filter on the highest _visible_ level. A regression test was added and confirmed to fail
   with the fix reverted.
4. **`RequireRole` redirected during session loading.** Found by a component test; the guard now
   waits for the `/auth/me` query.
5. **React anti-pattern flagged by `eslint-plugin-react-hooks`.** Forms copied server data into state
   in effects. They were refactored into keyed child components initialized with `useState(initial)`.
6. **Date locale.** Charts followed the OS locale (Chinese month names); they are pinned to `en-US` for a
   consistent English UI.
7. **Sign-out did not return to the login page (found in manual testing).** After "Sign out" the
   shell and the user's name stayed on screen, and protected pages showed "Authentication
   required". Cause: `logout()` called `queryClient.clear()`, which also removed the `['me']`
   query object that `useQuery` in `AuthProvider` was subscribed to; the following
   `setQueryData(['me'], null)` created a new query nobody observed, so React never re-rendered
   with `user = null`. (Login seemed fine only because the login mutation re-rendered the
   provider.) Fixed by updating the session query in place and removing only the other queries
   (`switchSession`), which is also used by the global 401 handler. Explicit sign-out navigates
   to `/login` without remembering the previous page. Six RTL regression tests (5 failed before
   the fix) and two server tests for cookie clearing; verified in headless Edge for a teacher and
   a student: redirect, `Set-Cookie` expiry, no cookie left, Back button and direct URLs stay on
   `/login`, `/auth/me` returns 401.
8. **Long emails overflowed the sidebar (found in manual testing).** With
   `benjamin.anderson.20@students.riverside.edu`, the email ran 56 px past the sidebar on desktop
   (48 px in the mobile drawer), and the Sign out button stuck out with it. Cause: the footer is a
   grid with an implicit `auto` column, which grows to its widest unbreakable content, and an email
   has no line-break opportunities. Fixed with `grid-template-columns: minmax(0, 1fr)`; role and
   email are now a wrapping flex row, so an email that fits stays fully visible (beside or below the
   role, as before), and only an email wider than the sidebar is cut with `text-overflow: ellipsis`
   (`min-width: 0` on the flex item) and shown in full in a `title` tooltip. The same email widened
   the Account page at 320 px (scroll width 324 px); its header now uses `overflow-wrap: anywhere`.
   Five RTL tests load the real stylesheet and assert the computed styles (all five failed before
   the fix); jsdom has no layout engine, so the pixel check runs in a real browser.
9. **Switching accounts triggered "Too many attempts" (found in manual testing).** The credential
   limiter counted every request per IP, successful sign-ins included, and login, registration and
   password change shared one counter. During development all traffic arrives from localhost
   through the Vite proxy, so ordinary role switching (plus automated browser checks) used up the
   20 attempts in 15 minutes. The limiter was also skipped in tests, so none of this was covered.
   Fixed: only failed attempts count (`skipSuccessfulRequests`), each endpoint has its own counter,
   the 429 message says when to retry, and the limits come from `AUTH_RATE_LIMIT_MAX` /
   `AUTH_RATE_LIMIT_WINDOW_MINUTES` (production defaults 20 per 15 min; `.env.example` uses a
   1-minute window for development). Six integration tests build an app with a small limit (five
   failed against the old behavior). In headless Edge, 30 sign-ins switching between Admin, Teacher
   and Student all returned 200; failed attempts were blocked with `429` and `Retry-After`, the login
   page showed "Try again in 15 seconds", and sign-in worked again after the window.

## Account security enhancement (2026-11-05)

Replaced the "student number + email" self-registration (anyone who knew both could claim an
unactivated student) with one-time activation invites, and added a forced password change on the
first sign-in of admin-created accounts.

- **Migration** `20261106052320_account_security`: adds `users.mustChangePassword` (default `false`)
  and the `activation_tokens` table. Generated with `prisma migrate diff` from the committed schema,
  reviewed (only `ADD COLUMN` / `CREATE TABLE` / indexes / foreign keys) and applied to the dev
  database with `prisma migrate deploy`. Data afterwards: 11 users, 60 students, 1,440 grades and
  3,240 attendance records, unchanged; 0 accounts flagged, so every demo login still works.
- **Tests:** 39 new server tests (activation 16, delivery disabled 2, environment validation 4,
  first sign-in 10, authorization 4, rate limit 1, auth 2) and 14 new web tests; the 5 tests of the
  removed registration endpoint were replaced by one proving it can no longer create an account.
- **Browser (headless Edge, dev servers):** 41 checks across scenario A (admin creates a profile,
  invites, the student activates and sees their own data), B (temporary password, forced change,
  old session revoked server-side, re-login) and C (invalid, used, replaced and expired links,
  student and teacher RBAC, cross-teacher 404s, disabled account not re-activated), all passing
  with 0 page errors. A second script checked the session-ending navigations (15 checks).
- **Test data cleanup:** the browser checks created clearly named records in the dev database (6
  `E2E-*` student profiles, 3 student logins, 4 `e2e.teacher.*` accounts, 3 enrollments, 9
  activation tokens), none of which any other row referenced. They were removed in one transaction
  that deleted exactly those rows and would have rolled back unless the legitimate data still
  matched a snapshot taken beforehand: 11 accounts (identical fingerprints of email, password hash,
  status, session version and first-login flag), 60 students, 180 enrollments, 180 risk alerts,
  1,440 grades and 3,240 attendance records. No reset or re-seed. A stray test-database directory
  at the repository root (from running vitest outside `server/`) was deleted after confirming no
  PostgreSQL process used it; the test setup now resolves that directory from the server package.

Problems found while building it:

1. **Deadlock between two activations for one student.** The concurrency test with two different
   valid tokens got a 500: PostgreSQL `40P01`. Each transaction held its own token row and waited for
   the other's insert into the users email index. Fixed by locking the profile row first in every
   code path that touches a student's login or invites; the loser now gets 409. The test was then
   run five more times in a row, all passing.
2. **Preview showed the stored email casing** while the account uses the lowercased address. Fixed.
3. **The session was read from a context above the router**, which updates a tick after the cache,
   so the login page could see the previous user right after signing out. `useAuth()` now reads the
   session through its own query observer.
4. **Redirect races under router transitions** (found by the browser check, not by the jsdom tests).
   After a password change the "password changed" notice was lost, and after signing out from a deep
   page the next person was sent to that page. React Router applies navigations as transitions, so a
   route guard re-rendered with no user first and issued its own redirect. `flushSync` on the
   navigations did not fix it; making the competing redirects identical did: a deliberate session end
   is recorded (`sessionEnd`) and the guards redirect with the same state, and the login page's own
   redirect uses the same destination as its submit handler. Two web tests and three browser checks
   cover it, including returning to the previous page after an _expired_ session.

## Hardening (2026-12-14)

A resume-to-code audit of `main` (`7744005`) found five problems. Each was fixed on the branch
`hardening/audit-fixes` in its own commit, with regression tests that were run against the code
before the fix.

1. **Students received teachers' private notes.** `GET /students/:id/risk` used the staff `select`
   for every role, so a student's response contained the intervention note, the alert status and
   the raw metrics; only the UI hid them. Students now get their own shape, built field by field
   (`services/risk-views.ts`), and their tips come from the server. 9 tests; 3 failed before the fix.
2. **The public demo could be broken by any visitor.** With published admin credentials, anyone could
   change a shared password, disable an account, rename the school or delete a course with all its
   data. Added an opt-in `DEMO_MODE` with `DEMO_PROTECTED_EMAILS`, enforced in the services
   (`403 DEMO_RESTRICTED`) and explained in the UI. 18 integration tests (both modes), 4 environment
   tests, 5 web tests.
3. **Risk alerts drifted from enrollments.** A dropped student's alert kept counting on the dashboard
   until a full recalculation deleted it, and the deletion threw away the teacher's note. New and
   re-activated enrollments and re-activated students were not scored, inactive students still
   counted, a due-date change did not re-score, and two concurrent recalculations could overwrite a
   teacher's acknowledgement. Now an alert counts only while its enrollment and student are active
   (filtered when read, everywhere), the row is kept as history, a composite foreign key ties it to
   its enrollment (migration `20261214030000_risk_alert_enrollment_fk`), the missing triggers exist,
   and a per-course advisory lock plus `FOR UPDATE` serialize recalculations. 17 tests; 12 failed
   before the fix, including the lost acknowledgement. One existing test asserted the old deletion;
   it now asserts that the alert leaves every count at once and its row is kept.
4. **Gaps in API tests.** Four routes had no test at all and three only negative ones. 20
   integration tests now cover them and cross-teacher and cross-school reads and writes
   (assessments, bulk grades, grade history, enrollments, alerts, attendance, the directory). They
   found a bug: impossible dates were rolled forward (`2026-02-30` was stored as March 2); the date
   validator now rejects them.
5. **No repeatable browser tests.** The earlier browser checks were one-off scripts against the dev
   database. A Playwright suite (`e2e/`) now runs 12 tests over 9 workflows against throwaway local
   stacks, and CI runs it as a second job.

Problems found while doing it:

1. **Overlapping queries on one connection.** After adding the alert → enrollment relation, the tests
   printed pg's `client.query() when already executing` deprecation warning. Bisecting by commit and
   then by query showed Prisma (driver adapter) issuing overlapping queries on one transaction
   connection when a composite-key relation was selected inside a batch `$transaction` or an
   `update`. The list now runs its two queries with `Promise.all`, the alert update reads the alert
   back afterwards, and the evaluation queries run in sequence. A per-file rerun of the suite shows no
   warnings.
2. **A port held after the E2E run on Windows.** Playwright can only force-kill its web servers on
   Windows, so the stack's own shutdown never ran, and a PostgreSQL worker outlived its postmaster
   with port 5435 open; the next run timed out. A global teardown now stops each cluster with
   `pg_ctl stop` before Playwright kills the servers, and a stack refuses to start on a busy port
   with a message saying so. Every run since has left no process behind.
3. **No student outside a teacher's scope in the seed.** The seed enrolls every student in one course
   of each teacher, so the teacher-scope E2E test creates its own student in another teacher's course.

**Measured results** at that point, before the security review below (Windows 10, Node 24.14,
2026-12-14):

```
server  Test Files 14 passed (14)   Tests 194 passed (194)    28 unit, 166 integration
web     Test Files  5 passed (5)    Tests  38 passed (38)     33 definitions; 2 parameterized (4 + 3 cases)
e2e     9 spec files                12 passed (about 55 s)    Microsoft Edge, two local stacks
```

Server coverage (`npm run test:coverage -w server`; `src/**/*.ts` without the generated Prisma
client and `src/server.ts`): lines 97.40% (975/1001), statements 96.00% (1105/1151), functions
99.42% (348/350), branches 81.65% (512/627). Before: lines 92.61%, statements 90.75%, functions
93.69%, branches 75.91%. The web app's coverage is not measured.

**Upgrade rehearsal and production smoke test** (local only, on throwaway embedded PostgreSQL): a
database built by `main` (its two migrations and its seed: 180 enrollments, 180 alerts, 1,440
grades, 3,240 attendance records), with one HIGH-risk enrollment dropped the way the old code leaves
it, then this branch's `prisma migrate deploy`. The preflight query returned 0; the foreign key was
added with every row count unchanged; a second deploy had nothing to apply. The production build
then served it with `NODE_ENV=production`: health 200, Helmet headers (CSP, HSTS, nosniff), SPA deep
links, an `HttpOnly; Secure; SameSite=Lax` cookie, the dashboard's at-risk count (16) equal to a SQL
count of current alerts, the dropped enrollment's alert absent from lists but kept with its note,
and a full recalculation that no longer deletes it. With `DEMO_MODE=true` a valid school edit and a
protected password change got `403 DEMO_RESTRICTED`; `DEMO_MODE=true` without a protected list, and
an empty `DEMO_MODE`, both stopped the server at startup (30 checks, all passing).

At this point `npm audit` listed 13 advisories (1 critical, 3 high, 9 moderate), 4 of them in
production dependencies: `cross-spawn` 7.0.6 (critical; command injection on Windows) and `effect`
3.20.0 (high), both pulled in by the Prisma CLI. The security review below dealt with them.

## Security review (2026-12-14)

A last review before pushing the branch looked at every route a student can call, the dependency
advisories, the new migration and the release procedure.

**What students received.** The student-reachable routes return the same resources staff use, and
four of them sent more than any student screen shows. Each now picks its shape by role in
`services/student-views.ts`; staff responses are unchanged.

1. `GET /students/:id/attendance` returned the note a teacher records with a mark (for example why
   an absence was excused). A student's query no longer selects it.
2. Class averages could give a classmate's score away. With two graded scores, a student who knows
   their own works the other one out exactly (an existing test asserted exactly that: 87.5 next to
   the student's 85). `GET /courses/:id/assessments` also sent the graded count, so with one graded
   classmate the "average" was that classmate's score. Students now get a class average only when it
   pools at least 5 graded scores, and no graded count.
3. Course responses included the teacher's email, which is also their sign-in name. No student screen
   uses it; students now get the name and department.
4. `GET /school` sent school-wide head counts. Not personal data, but no student screen uses them;
   they are now for staff (data minimization rather than a vulnerability).

10 integration tests (`student-disclosure.test.ts`); 7 failed against the code before the change.
The other 3 check that staff keep the note and email and that out-of-scope callers still get 404.
Two existing assertions moved to the staff view: the 87.5 class average (a student now gets `null`
there) and the school counts. The Playwright student test now also checks, against the seeded
build, that class averages still appear (seeded classes have about 30 students) and that no teacher
email or attendance note reaches the student.

**Dependencies.** `npm audit fix` without `--force` (its plan reviewed with `--dry-run` first)
updated only `package-lock.json`, within the ranges the manifests already declare: `cross-spawn`
7.0.6 → 7.1.2, `eslint` 10.14.0 → 10.17.0, `typescript-eslint` 8.72.1 → 8.76.0 (with `minimatch`
10.2.6 → 11.0.13). 13 advisories became 1 (counted three times, through `effect`, `@prisma/config`
and `prisma`). The one left is a ReDoS in `effect` 3.20.0 (GHSA-7589-6fvf-x4pw), which
`@prisma/config` 7.10.1 pins exactly. 7.10.1 is the newest Prisma 7; npm's only fix is a downgrade to
Prisma 6.12, and overriding the pin would change what the production start command runs, untested
by Prisma. The package is only loaded by the Prisma CLI to read `prisma.config.ts`; `@prisma/config`
never uses the affected `Schema.TemplateLiteral`, and the built server references neither package.
`cross-spawn`'s advisories were Windows-only; Render runs Linux.

**Migration and rollback rehearsal** (local only, embedded PostgreSQL, 19 checks, all passing). On a
database built by `main`: after this branch's upgrade, `main`'s `migrate deploy` still succeeds (it
ignores an applied migration it does not know), and `main`'s server recalculates, drops an
enrollment and deletes a course with the new foreign key in place, leaving no alert without an
enrollment. With an alert deliberately left without its enrollment, the preflight returned 1 and the
upgrade failed (`P3018`) without a partial change. But `main`'s `migrate deploy` then failed too
(`P3009`), so the deploy Render keeps serving would not survive its next restart, and on the free
plan every wake-up from sleep is a restart. `prisma migrate resolve --rolled-back` fixed that, and
after removing the orphan the upgrade succeeded. `docs/DEPLOYMENT.md` now says this.

**Pushing and pull requests.** `render.yaml` sets no `branch` and no `previews`, and the CI workflow
has no secrets or deploy step, so pushing the branch or opening a pull request deploys nothing from
the repository's configuration. Render's per-service Pull Request Previews setting is only in the
dashboard and has not been checked; a preview would run `migrate deploy` with the service's
database, so it must be off.

**Final measured results** (Windows 10, Node 24.14, 2026-12-14):

```
server  Test Files 15 passed (15)   Tests 204 passed (204)    28 unit, 176 integration
web     Test Files  5 passed (5)    Tests  38 passed (38)     33 definitions; 2 parameterized (4 + 3 cases)
e2e     9 spec files                12 passed (1.1 min)       Microsoft Edge, two local stacks
```

Server coverage: lines 97.44% (990/1016), statements 96.07% (1125/1171), functions 99.43% (355/357),
branches 82.78% (529/639). Format, lint (ESLint 10.17), typecheck and the production build pass. A
scan of the branch's changes found no connection strings, keys or tokens; only `server/.env.example`
is tracked.

## Environment notes

- On Windows, stopping the shell that runs `npm run dev` can leave `tsx watch` and its child running,
  still holding port 4000 with the old configuration. Check with
  `Get-NetTCPConnection -LocalPort 4000 -State Listen` and stop the tree with `taskkill /PID <pid> /T /F`.

## Not yet done

- Email delivery for activation invites. Until it exists, production keeps `INVITE_DELIVERY=disabled`.
- Password reset ("forgot password") and an admin reset for existing accounts.
- Docker image (not needed for the Render deployment; can be added later).
- The hardening branch has not been pushed, so neither CI job has run it on GitHub yet; demo mode is
  not enabled on the live demo until the branch is deployed and the variables are set.
- The `effect` advisory clears with a Prisma release that updates its pin.
