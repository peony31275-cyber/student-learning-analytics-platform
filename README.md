# Student Learning Analytics Platform

**[Live Demo](https://learning-analytics-9bfz.onrender.com)** · [Demo accounts](#demo-accounts)

A full-stack web application for schools: teachers manage students, courses, grades and
attendance; a **rule-based, explainable early-warning engine** flags students who need
support; students track their own progress. Admins manage users, school data and the
risk-engine configuration.

> Stack: React 19 · TypeScript · Vite · TanStack Query · Recharts · Node.js · Express 5 ·
> Zod · Prisma 7 · PostgreSQL (Neon) · Vitest · Supertest · React Testing Library

## Demo accounts

Sign in on the [live demo](https://learning-analytics-9bfz.onrender.com) or a
[local install](#getting-started-local). Every account uses the password `Password123`; the
**Demo accounts** buttons on the sign-in page fill in the form for you.

| Role    | Email                                                   | What to try                                                                                    |
| ------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Admin   | `admin@riverside.edu`                                   | School-wide dashboard and data, **Users** (staff accounts), **Settings** (early-warning rules) |
| Teacher | `teacher1@riverside.edu` (also `teacher2`, `teacher3`)  | Dashboard, students and risk alerts for the courses they teach; grade entry and attendance     |
| Student | `student1@riverside.edu` (also `student2` … `student5`) | **My progress**: own grades and attendance, plus their risk level with reasons and tips        |

All student, teacher, and school records are synthetic demo data created for testing and demonstration purposes.
The live demo is a public demonstration, not a production system: no school uses it and it holds no
real student records.

The live demo runs on a free Render instance, which sleeps after a period without traffic, so the
first visit can take up to a minute while the server starts.

Because the demo logins are public, the server has an opt-in [public demo mode](#public-demo-mode) that keeps
the shared accounts and the school settings intact while visitors try everything else.

## Features

| Area                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Auth & RBAC**           | Student activation through one-time invite links (24 h, single use, only a SHA-256 hash stored, revoked when reissued), forced password change on first sign-in for admin-created accounts (enforced by the API), login, logout, logout-everywhere. bcrypt, JWT in an httpOnly cookie, `tokenVersion` revocation, per-endpoint rate limits on failed attempts. Three roles (Admin / Teacher / Student) checked on every route, plus row scoping in the service layer (application code, not PostgreSQL Row-Level Security) and role-specific responses: students never receive teachers' notes. |
| **Student management**    | Create, list, search, filter (course, grade, risk), paginate, view and update students. Teachers only see students enrolled in their courses.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Courses & performance** | Courses, enrollments (enroll / drop / re-enroll), assessments with weights, bulk grade entry with an audit history of every change, attendance taking per class meeting.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Analytics dashboard**   | Overview KPIs, weekly score trends (overall / by course), course comparison, attendance by week and attendance-rate bands, at-risk distribution with top causes, per-student progress against the class average. Every chart has a tooltip, a legend where needed and a table view; light and dark themes.                                                                                                                                                                                                                                                                                      |
| **Early-warning engine**  | Four transparent rules (recent performance, declining trend, attendance, completion) produce a 0–100 score and a LOW / MEDIUM / HIGH level. Admins set the thresholds per school in **Settings**; results are persisted with the reasons; recalculation runs after grade, attendance and enrollment changes or on demand. Alerts only count while the enrollment and the student are active, and a dropped student's alert is kept as history.                                                                                                                                                  |

## Architecture

```
 Browser (React SPA)                          Server (Node.js / Express 5)                 PostgreSQL (Neon)
┌─────────────────────────┐   /api/v1/*    ┌──────────────────────────────────────┐   ┌──────────────────────┐
│ pages → hooks/queries   │ ─────────────► │ routes → authenticate → requireRole  │   │ 12 business tables   │
│ TanStack Query cache    │  JSON + cookie │   → controllers (Zod parse)          │   │ + _prisma_migrations │
│ Recharts charts         │ ◄───────────── │   → services (business rules,        │──►│ FKs, unique and      │
│ httpOnly cookie session │                │      access scoping, transactions)   │   │ composite indexes    │
└─────────────────────────┘                │   → domain/risk (pure rule engine)   │   └──────────────────────┘
                                           │ error-handler → { error: {…} }       │
                                           └──────────────────────────────────────┘
```

- **Layered backend.** Controllers only validate input and shape responses; services own the
  business rules; `domain/risk` is pure TypeScript with no I/O. See
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **Authorization in one place.** `services/access.service.ts` defines what each role can see, and
  every query composes those `where` fragments. Out-of-scope IDs return 404 to prevent ID probing.
  This is application-level authorization: the database has no Row-Level Security policies, so
  every query must go through these services (see [ARCHITECTURE.md §4](docs/ARCHITECTURE.md#4-authorization-two-layers)).
- **Database design.** Covered in [docs/DATABASE.md](docs/DATABASE.md): relationships,
  constraints and why each index exists.
- **API reference.** See [docs/API.md](docs/API.md).

## Getting started (local)

Requirements: **Node.js ≥ 20.19** (developed on 24) and npm. No Docker or local PostgreSQL install is
needed: `npm run db:local` runs a real PostgreSQL 18 server from npm-distributed binaries.

```bash
npm install                                 # installs all workspaces, generates the Prisma client
cp server/.env.example server/.env          # then set JWT_SECRET (see the comment in the file)

npm run db:local                            # terminal 1: local PostgreSQL on port 5433 (leave running)
npm run db:migrate -w server                # apply migrations
npm run db:seed -w server                   # demo data + initial risk evaluation (re-runnable)
npm run dev                                 # terminal 2: API on :4000 and web on :5173
```

Open http://localhost:5173 and sign in with one of the [demo accounts](#demo-accounts) (the seed
creates them).

### Trying student activation and first sign-in locally

There is no email service, so `server/.env.example` sets `INVITE_DELIVERY=dev-link`: the API returns
the activation link to the staff member who creates it. This mode is for local development only; the
server refuses to start with it when `NODE_ENV=production`, where invites stay disabled (503) until a
secure delivery channel such as email is added.

**Student activation**

1. Sign in as `admin@riverside.edu` (or as a teacher, for a student in one of their courses).
2. Open **Students**, then a student whose header says "no login yet" (or use **Add student** and give
   the student a school email).
3. Click **Invite to activate**, then **Create link**, and copy the link. It is valid for 24 hours and
   works once; creating a new link replaces the old one.
4. Open the link in a private window, choose a password, then sign in with the school email.
   The student lands on **My progress** and only sees their own data.
5. To see the error states, open the same link again (already used), open an older link after
   creating a new one (replaced), or change a character of the token (not valid).

**Teacher first sign-in**

1. As the admin, open **Users** and choose **Add staff user**, with role Teacher and a temporary password.
2. Sign in as the new teacher in a private window. The app shows **Set your own password**, and the
   API answers `403 PASSWORD_CHANGE_REQUIRED` to everything else until then.
3. After the change every session ends; sign in again with the new password to reach the dashboard.

The demo accounts above are not affected: existing accounts have `mustChangePassword = false`.

## Public demo mode

`DEMO_MODE=true` is meant for a deployment whose logins are published, like the live demo. It is off
by default, and with it off nothing below applies. `DEMO_PROTECTED_EMAILS` lists the shared accounts
(the server refuses to start in demo mode without it). The server enforces the rules and answers
`403 DEMO_RESTRICTED`; the UI explains them and disables the matching buttons.

| Restricted in demo mode                                                                              | Still allowed                                                                                                                    |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Changing the password of, signing out everywhere, or disabling an account in `DEMO_PROTECTED_EMAILS` | Signing in and out, and everything for accounts visitors create themselves                                                       |
| Editing the school profile and the early-warning settings                                            | Grade entry, attendance, acknowledging and resolving alerts, recalculating risk                                                  |
| Deleting a course that is not empty, or an assessment that has grades                                | Creating students, courses, assessments and staff users; enrolling and dropping; deleting empty courses and ungraded assessments |

Visitors can still change ordinary records such as grades. There is deliberately no automatic reset;
see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#public-demo-mode) for the trade-offs and how to enable it.

## Local database safety

`server/.env` always points at the local database, so `npm run dev`, the tests and `npm run db:seed`
never touch the cloud. The Neon connection strings live in `server/.env.neon` (git-ignored) and are
only read by `npm run db:neon:status` / `db:neon:deploy`. `db:migrate`, `db:seed` and `db:reset`
refuse to run against anything but localhost (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## Scripts

| Command                                                       | Purpose                                                                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                                 | API (tsx watch) + web (Vite) together                                                                                                       |
| `npm test`                                                    | Server tests (starts its own throwaway PostgreSQL on port 5434), then web tests                                                             |
| `npm run test:e2e`                                            | Playwright tests of the production build against two throwaway local stacks (run `npm run build` first; see [Testing](#testing))            |
| `npm run lint` / `npm run typecheck` / `npm run format:check` | Static checks for all workspaces                                                                                                            |
| `npm run build`                                               | Prisma generate + `tsc` for the server, type-check + Vite build for the web                                                                 |
| `npm start`                                                   | Production: apply pending migrations, then serve API + built SPA                                                                            |
| `npm run db:seed -w server`                                   | Reset and seed demo data in the local database (refuses non-local databases, and `NODE_ENV=production` unless `SEED_ALLOW_PRODUCTION=true`) |
| `npm run db:neon:status -w server` / `db:neon:deploy`         | Migration status of Neon / apply pending migrations to Neon, using `server/.env.neon`                                                       |
| `npm run test:coverage -w server`                             | Server tests with a coverage report                                                                                                         |

## Testing

Measured on the development machine on 2026-12-14 (see [docs/DEV_LOG.md](docs/DEV_LOG.md) for the
record). Counts are tests as Vitest and Playwright report them.

- **Server: 204 tests** in 15 files: 28 unit tests (risk engine, environment validation) and 176
  integration tests that go through the full HTTP stack against a real PostgreSQL database. They
  cover authentication, student activation (valid, invalid, expired, reused, revoked and concurrent
  tokens, disabled accounts), the first-sign-in password change, rate limiting, the authorization matrix (role checks,
  an object-level sweep of every student and course endpoint, cross-teacher and cross-school reads
  and writes), what each role's responses contain (staff notes, teacher emails, school counts and
  small-class averages stay away from students), demo mode on and off, risk-alert consistency
  (drops, re-enrollment, student status, concurrent recalculation, injected failures), CRUD,
  validation, transactions, analytics numbers checked by hand, and the alert lifecycle.
- **Web: 38 tests** in 5 files (React Testing Library; 33 test definitions, two of them
  parameterized): data states, risk explanations for staff and students, login, sign-out, route
  guards, activation, the forced password change, the invite dialog, sidebar layout and demo mode.
- **End-to-end: 12 Playwright tests** in 9 files covering admin, teacher and student workflows,
  access restrictions, demo mode and sign-out, in a real browser against the production build.
- **Server coverage** (`npm run test:coverage -w server`, all of `server/src` except the generated
  Prisma client and the `server.ts` entry point): lines 97.4%, statements 96.1%, functions 99.4%,
  branches 82.8%; `domain/risk` 100% of lines. The web app's coverage is not measured.
- CI (`.github/workflows/ci.yml`) has two jobs, run on pushes to `main` and on pull requests: format, lint,
  typecheck, the server and web tests against a PostgreSQL service container and the production
  build; and the Playwright suite.

### End-to-end tests

```bash
npm run build                       # the suite tests the production build
npx playwright install chromium     # once; or use an installed browser: E2E_CHANNEL=msedge (or chrome)
npm run test:e2e
```

Playwright starts two stacks and stops them afterwards: port 4100 (normal) and port 4101
(`DEMO_MODE=true`), each with a fresh embedded PostgreSQL (ports 5435 and 5436), the migrations and
the deterministic seed. Database variables from your shell are ignored and the URL is always
localhost, so the suite cannot reach Neon or the live demo. A failure leaves a screenshot and a trace
in `e2e/test-results/`; `npx playwright show-report e2e/playwright-report` opens the HTML report.

## Deployment

The [live demo](https://learning-analytics-9bfz.onrender.com) is one Render web service: Express
serves both `/api` and the built React app, so the auth cookie is same-origin. The database is Neon
PostgreSQL. `render.yaml` is a ready-made blueprint; step-by-step instructions, including Neon
setup, are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Project structure

```
server/
  prisma/            schema.prisma, migrations/, seed.ts
  scripts/           local PostgreSQL launcher (embedded-postgres), local-only DB guard
  src/
    config/          Zod-validated environment
    controllers/     HTTP adapters (parse → service → respond)
    domain/risk/     pure early-warning engine: config, metrics, rules
    lib/             prisma client, jwt, password hashing, logger
    middleware/      authenticate, requireRole, error handler
    routes/          route map with per-route role requirements
    services/        business logic, access scoping, analytics SQL
    validators/      Zod request schemas
  tests/             unit + integration tests, fixtures
web/
  src/
    charts/          chart kit + Recharts charts
    components/      layout, guards, UI primitives, risk explanation
    hooks/           auth context, debounce
    pages/           route screens
    services/        typed fetch client, endpoint map, query keys
    types/           API DTO types
  tests/             React Testing Library tests
e2e/
  support/           throwaway local stacks (embedded PostgreSQL + seed + production build), helpers
  tests/             Playwright specs
docs/                architecture, database, API, deployment, development log
```

## Scope and honest limitations

- The risk engine is a **transparent rule-based rubric, not a machine-learning model**. It does not
  predict outcomes; it flags combinations of known warning signs, and it explains each one.
- Activation invites need a delivery channel. There is no email integration yet, so in production
  invites are disabled; only the development-only `dev-link` mode shows links to staff.
- There is no "forgot password" flow and no admin password reset for existing accounts.
- Sessions are single JWTs (8h) with server-side revocation via `tokenVersion`; there is no refresh-token rotation.
- Rate limits are kept in process memory, which is right for one instance; several instances would need a shared store such as Redis.
- Multi-school data isolation is implemented and tested, but there is no UI to create schools (seeded).
- Data scoping is enforced by the application, not by PostgreSQL Row-Level Security: code that
  queried the database without the access services would not be restricted.
- Risk alerts drop out of every view as soon as an enrollment or a student stops being active
  (guaranteed by the queries). Re-scoring after a change is best effort: if it fails, the change is
  still saved, the error is logged and the scores catch up on the next recalculation.
- Demo mode protects the shared accounts and settings, not every record: visitors can change grades,
  attendance and other ordinary data, and nothing resets them automatically.
- Students see a class average only once it pools 5 graded scores, so no single classmate's score
  can be worked out from it. A student comparing the average before and after a teacher grades a
  small batch could still estimate that batch.
- `npm audit` reports one high-severity advisory: a ReDoS in `effect` 3.20.0 (GHSA-7589-6fvf-x4pw),
  which Prisma 7.10.1's CLI pins exactly. It is only loaded by the CLI to read `prisma.config.ts`,
  which never uses the affected `Schema.TemplateLiteral`, and the running server does not load it.
  No Prisma 7 release ships a fixed version yet; npm's only offered fix is a downgrade to Prisma 6.
- There are no users, adoption figures or measured educational outcomes: the data is synthetic.
