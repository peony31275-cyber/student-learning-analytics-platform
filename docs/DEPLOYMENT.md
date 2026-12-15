# Deployment guide: Neon PostgreSQL + Render

Target setup: **one Render web service** (Node) that runs migrations, serves `/api`, and serves
the built React app; **Neon** hosts PostgreSQL. Both have free tiers. The
[live demo](https://learning-analytics-9bfz.onrender.com) has run this way since 2026-11-06, on the
free plan, with synthetic seed data only.

```
Browser ──HTTPS──► Render web service (Express: /api + static SPA) ──TLS──► Neon PostgreSQL
```

## 1. Create the Neon database

1. Sign up at <https://neon.tech> (GitHub login works).
2. **Create project** → name it `learning-analytics`, PostgreSQL version 17 (or the default).
3. **Region:** pick the one closest to where the API will run. Database round-trips dominate
   latency, so the API and the DB should be in the same region. For Render's _Virginia_ region, choose
   **AWS US East (N. Virginia), `us-east-1`**; for Render _Oregon_, choose **AWS US West (Oregon)**.
4. Open **Dashboard → Connect**. You need two connection strings for the same database:
   - **Pooled** (toggle _Connection pooling_ **on**; the host contains `-pooler`). This is `DATABASE_URL`, used by the running app.
   - **Direct** (pooling **off**). This is `DIRECT_URL`, used by `prisma migrate`. Migrations
     need a direct session: PgBouncer in transaction mode does not support the advisory locks
     migrations use.

   Both look like `postgresql://USER:PASSWORD@HOST/neondb?sslmode=require`. Keep `sslmode=require`.

> Never commit these strings. They only go into `server/.env.neon` (git-ignored) and the Render
> dashboard, never into `server/.env`.

## 2. Keep the Neon strings in `server/.env.neon` and run the migrations from your machine

`server/.env` stays pointed at the local database, so `npm run dev`, the tests and
`npm run db:seed` never reach Neon. Put the two Neon strings in their own file, which the `.env.*`
rule in `.gitignore` keeps out of Git:

```bash
# server/.env.neon
DATABASE_URL="postgresql://…-pooler…/neondb?sslmode=require"
DIRECT_URL="postgresql://…/neondb?sslmode=require"
```

Only two scripts read it, through `server/prisma.neon.config.ts`, which also refuses a `DIRECT_URL`
that is pooled or not on Neon:

```bash
npm run db:neon:status -w server   # which migrations Neon has
npm run db:neon:deploy -w server   # apply prisma/migrations to Neon (prisma migrate deploy)
```

The scripts that reset or wipe data (`db:migrate`, `db:seed`, `db:reset`) refuse to run unless
`DATABASE_URL` and `DIRECT_URL` point at localhost, and the test suite refuses a non-local
`TEST_DATABASE_URL`. A cloud string pasted into the wrong file stops them before anything happens.

Prisma 7 notes: there is no `url` in `schema.prisma` any more. The CLI reads the connection from
`server/prisma.config.ts` (DIRECT_URL, falling back to DATABASE_URL), and the app connects with
`@prisma/adapter-pg` using DATABASE_URL.

## 3. Push the code to GitHub

```bash
git remote add origin https://github.com/<you>/student-learning-analytics.git
git push -u origin main
```

## 4. Create the Render service

1. Sign up at <https://render.com> with GitHub.
2. **New → Blueprint**, pick the repository. Render reads `render.yaml` (build:
   `npm ci --include=dev && npm run build`, start: `npm start`, health check `/api/health`).
   Or create a **Web Service** by hand with the same commands.
3. Set the environment variables marked `sync: false`:

| Variable                | Value                                                                                                                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Neon **pooled** string                                                                                                                                                                       |
| `DIRECT_URL`            | Neon **direct** string                                                                                                                                                                       |
| `CORS_ORIGINS`          | your Render URL, e.g. `https://learning-analytics.onrender.com`                                                                                                                              |
| `JWT_SECRET`            | generated automatically by the blueprint (or `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`)                                                               |
| `INVITE_DELIVERY`       | already `disabled` in `render.yaml`. Keep it until a secure delivery channel (email) exists: invites then answer 503 and no token is created. `dev-link` is refused at startup in production |
| `APP_URL`               | only needed once invites are delivered: the public URL used in activation links, e.g. `https://learning-analytics.onrender.com`                                                              |
| `DEMO_MODE`             | `true` for a deployment whose logins are published, like the live demo; unset or `false` otherwise. Any other value stops the server at startup. See [Public demo mode](#public-demo-mode)   |
| `DEMO_PROTECTED_EMAILS` | required when `DEMO_MODE=true`: the comma-separated shared logins to protect (the seed's are listed in `server/.env.example`)                                                                |

`NODE_ENV=production`, `WEB_DIST_DIR=web/dist` and the rest are already set in `render.yaml`.
Leave `AUTH_RATE_LIMIT_MAX` and `AUTH_RATE_LIMIT_WINDOW_MINUTES` unset in production: the defaults
(20 failed sign-in attempts per IP per 15 minutes) are the production values. The 1-minute window
in `.env.example` is for local development only.

4. Deploy. `npm start` runs `prisma migrate deploy` before starting the server, so the schema is
   always current.

### Seeding demo data on Neon (optional, once)

The seed starts with a `TRUNCATE` of every application table, so run it only on a new, empty
database. `npm run db:seed` is local-only. To seed Neon on purpose, load the Neon strings explicitly
from `server/`. Later `--env-file` values override earlier ones, so the Neon URLs replace the local
ones and the rest of `.env` still applies:

```bash
npx tsx --env-file=.env --env-file=.env.neon prisma/seed.ts
```

In the Render shell the Neon strings are already the environment, and the seed refuses
`NODE_ENV=production` unless told otherwise:

```bash
cd server && SEED_ALLOW_PRODUCTION=true npx tsx prisma/seed.ts
```

## 5. Verify the deployment

```bash
curl https://<your-app>.onrender.com/api/health
```

Then log in through the UI with a demo account and check: dashboard charts load, a teacher can
save grades and attendance, the alerts page shows explanations, and a student account only
sees its own data.

## Public demo mode

The live demo publishes its logins, so any visitor can sign in as the admin. Without protection, one
visitor could change a shared password, disable an account or delete a course, and the demo would be
broken for everyone after them. Two designs were considered:

- **A. Protect what makes the demo unusable** (chosen): the listed shared accounts cannot have their
  password changed, be signed out everywhere or be disabled; the school profile and early-warning
  settings are read-only; a course can only be deleted while it is empty and an assessment while it
  has no grades. Everything else works, so a visitor can enter grades, take attendance, acknowledge
  alerts, add students, courses and staff users, and see the risk engine react.
- **B. A read-only demo**: safest, but a visitor could not try the workflows the project is about.

The cost of A is that ordinary data can drift: visitors can change grades, attendance, names and
enrollments. There is deliberately no scheduled reset or automatic re-seed. If the demo data ever
needs restoring, re-seeding is a manual, destructive step for the owner (see "Seeding demo data on
Neon" above).

The server enforces every rule (`403 DEMO_RESTRICTED`, from `server/src/services/demo.service.ts`);
the UI only explains them and disables the matching buttons. To enable it, set both variables in the
Render dashboard (**Environment**). `render.yaml` declares them with `sync: false`, so a push never
turns the mode on or off by itself. Only list accounts whose `mustChangePassword` is `false` (all the
seeded ones): a protected account that still had to change its password could not do anything.

## Releasing a change to the live demo

Render redeploys on every push to `main`, and `npm start` applies pending migrations to Neon before
the server starts. Merging into `main` is therefore a production deploy and a production migration.
Because the migration runs in the start command, it also runs on every process start: deploys,
rollbacks, restarts, and each time the free instance wakes up after sleeping.

**What does not deploy.** Pushing another branch, or opening a pull request, deploys nothing from
this repository's configuration: `render.yaml` sets no `branch` (the service follows the branch it
was created with, `main`) and no `previews`, and the GitHub Actions workflow has no secrets and no
deploy step. Render also has a per-service **Pull Request Previews** setting that lives only in the
dashboard (off by default). Check that it is off before opening a pull request: a preview copies
the service's environment, so its `npm start` would run `migrate deploy` against the Neon database.

1. **Check locally first:** `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`,
   `npm run build` and `npm run test:e2e` (none of them can reach Neon).
2. **Check pending migrations:** `npm run db:neon:status -w server` (read-only). For
   `20261214030000_risk_alert_enrollment_fk`, run the preflight query in its `migration.sql` in the
   Neon SQL editor. It is read-only and must return `0`; otherwise the foreign key cannot be added.
   Do not skip it: see "Recovering from a failed migration" below.
3. **Set new environment variables before merging**, if the release needs them.
4. **Merge and watch the deploy** in the Render dashboard.
5. **Verify:** `curl https://learning-analytics-9bfz.onrender.com/api/health`, then the checks in
   section 5.

The two cases below need different steps. Tell them apart in the deploy log: a failed migration
stops `migrate deploy` with `P3018` and the new deploy never goes live; a successful one logs
"All migrations have been successfully applied".

### Recovering from a failed migration

The new deploy never starts and Render keeps the previous one serving, but only until that process
next restarts. Prisma records the failed migration, and from then on every `migrate deploy` stops
with `P3009` ("migrate found failed migrations"), including the one in the old deploy's own start
command. On the free plan the next wake-up after sleeping is such a restart, so the live demo would
go down. Resolve it right away, from `server/` in a checkout that contains this migration, with
`server/.env.neon` in place:

```bash
npx prisma migrate resolve --rolled-back 20261214030000_risk_alert_enrollment_fk --config prisma.neon.config.ts
```

This only marks the failed attempt as rolled back in `_prisma_migrations`. The failed statement
itself changed nothing: adding a constraint is a single statement, so it is applied completely or
not at all. Then find the cause (the PostgreSQL error in the deploy log, and the preflight query),
remove what the preflight found (alerts with no enrollment) and deploy again (**Manual Deploy →
Deploy latest commit**).

### Rolling back after a successful migration

Do not run `migrate resolve --rolled-back` here: it only accepts a migration in a failed state. On
a migration that succeeded it stops with `P3012` and changes nothing.

- **Roll back the code and keep the key.** Render's **Rollback** restores the previous build and
  does not revert migrations, and nothing more is needed: the code before this migration works with
  the key in place, and its start command (`migrate deploy`) finds nothing to apply. To make the
  rollback permanent, also revert the merge on `main`; otherwise the next deploy of `main` brings
  the change back.
- **Remove the key only with a new migration** that drops it (with the composite relation removed
  from `schema.prisma`), released like any other change.
- **Do not drop the key by hand.** `_prisma_migrations` would still list the migration as applied,
  `migrate status` would still report the schema up to date, and no later deploy would add the key
  back. If it was dropped by hand anyway, re-add it with the `ALTER TABLE` statement in this
  migration's `migration.sql`.

### Rehearsal

The database side of every step above was rehearsed locally on embedded PostgreSQL, never on Neon,
with the migration files from before and after this change (the Render buttons were not):

- **Failed migration** (see the development log): with an alert left without its enrollment, the
  preflight returned 1 and the upgrade failed with `P3018`, leaving no partial change. `main`'s
  start command then failed with `P3009` until `migrate resolve --rolled-back` was run; after that,
  both `main`'s start and the retried upgrade succeeded.
- **After a successful migration:** `main`'s `migrate deploy` succeeded with the key in place, and
  `main`'s server recalculated, dropped an enrollment and deleted a course (see the development
  log). `migrate resolve --rolled-back` stopped with `P3012` and left `_prisma_migrations`
  unchanged. A new migration that drops the key applied cleanly, and `migrate status` was clean
  afterwards. A key dropped by hand went unnoticed by both `migrate status` and `migrate deploy`
  until it was re-added with the migration's own statement.

## Notes

- The free Render plan sleeps after inactivity, so the first request can take ~30–60 s. Neon's free
  tier also suspends compute when idle and resumes on the first query.
- The cookie is `Secure` in production, which requires HTTPS. Render provides it automatically.
- `trust proxy` is enabled in production so rate limiting sees the real client IP behind Render's proxy.
- No automated test targets the deployment: the server and web tests use a local or CI PostgreSQL,
  and the Playwright suite starts its own local stacks.
