/**
 * Starts one isolated local stack for the end-to-end tests:
 *
 *   1. a fresh embedded PostgreSQL cluster in e2e/.pgdata-<name> (deleted first),
 *   2. all migrations, then the deterministic seed (published demo accounts),
 *   3. the production build (server/dist + web/dist) in NODE_ENV=production.
 *
 *   tsx support/stack.ts --name app --port 4100 --pg-port 5435 [--demo]
 *
 * Playwright starts and stops it (playwright.config.ts). The database URL is
 * always built here for localhost; DATABASE_URL and similar variables from the
 * caller's environment are removed, so no command can reach Neon.
 */
import { type SpawnSyncOptions, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isLocalDatabaseUrl } from '../../server/scripts/db-url.js';
import { localUrl, startLocalPostgres } from '../../server/scripts/embedded-pg.js';
import { dataDirFor, e2eDir } from './stacks.js';

/** The seed's shared demo logins (server/prisma/seed.ts), protected in demo mode. */
export const DEMO_ACCOUNTS = [
  'admin@riverside.edu',
  'teacher1@riverside.edu',
  'teacher2@riverside.edu',
  'teacher3@riverside.edu',
  'student1@riverside.edu',
  'student2@riverside.edu',
  'student3@riverside.edu',
  'student4@riverside.edu',
  'student5@riverside.edu',
];

const root = path.resolve(e2eDir, '..');
const serverDir = path.join(root, 'server');
const serverEntry = path.join(serverDir, 'dist', 'server.js');
const webDist = path.join(root, 'web', 'dist');

const { values } = parseArgs({
  options: {
    name: { type: 'string' },
    port: { type: 'string' },
    'pg-port': { type: 'string' },
    demo: { type: 'boolean', default: false },
  },
});
const name = values.name;
const port = Number(values.port);
const pgPort = Number(values['pg-port']);
if (!name || !/^[a-z]+$/.test(name) || !port || !pgPort) {
  throw new Error('usage: stack.ts --name <a-z> --port <n> --pg-port <n> [--demo]');
}
const log = (msg: string) => console.log(`[stack:${name}] ${msg}`);

if (!existsSync(serverEntry) || !existsSync(path.join(webDist, 'index.html'))) {
  console.error(`[stack:${name}] Build missing. Run "npm run build" at the repository root first.`);
  process.exit(1);
}

// Inherit PATH etc., but nothing that names a database.
const baseEnv: NodeJS.ProcessEnv = { ...process.env };
for (const key of ['DATABASE_URL', 'DIRECT_URL', 'TEST_DATABASE_URL', 'SEED_ALLOW_PRODUCTION']) {
  delete baseEnv[key];
}

/** True if something already accepts connections on the port. */
const inUse = (p: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ port: p, host: '127.0.0.1' });
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });
for (const p of [port, pgPort]) {
  if (await inUse(p)) {
    console.error(
      `[stack:${name}] Port ${p} is already in use, probably by a stack left over from an ` +
        'interrupted run. Stop that process (on Windows: Get-NetTCPConnection -LocalPort ' +
        `${p} shows its id), then run the tests again.`,
    );
    process.exit(1);
  }
}

const dataDir = dataDirFor(name);
rmSync(dataDir, { recursive: true, force: true });
log(`starting PostgreSQL on port ${pgPort} (${path.relative(root, dataDir)})`);
const pg = await startLocalPostgres({ dataDir, port: pgPort, databases: ['sla_e2e'], quiet: true });
const databaseUrl = localUrl(pgPort, 'sla_e2e');
if (!isLocalDatabaseUrl(databaseUrl)) throw new Error('refusing a non-local database');
const dbEnv = { DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl };
// A throwaway signing key for this run only.
const jwtSecret = randomBytes(48).toString('base64url');

function run(label: string, command: string, args: string[], options: SpawnSyncOptions) {
  log(label);
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options,
  });
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status})`);
}

// Assigned once the database is ready; stop() may run before that.
let server: ReturnType<typeof spawn> | undefined = undefined;
let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  server?.kill();
  await pg.stop().catch(() => {});
  process.exit(code);
}
process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));

try {
  run('applying migrations', 'npx', ['prisma', 'migrate', 'deploy'], {
    cwd: serverDir,
    env: { ...baseEnv, ...dbEnv },
  });
  run('seeding demo data', 'npx', ['tsx', 'prisma/seed.ts'], {
    cwd: serverDir,
    env: {
      ...baseEnv,
      ...dbEnv,
      NODE_ENV: 'development',
      JWT_SECRET: jwtSecret,
      LOG_LEVEL: 'warn',
    },
  });
} catch (err) {
  console.error(`[stack:${name}]`, err);
  await stop(1);
}

const origin = `http://localhost:${port}`;
log(`starting the production build on ${origin}${values.demo ? ' (DEMO_MODE)' : ''}`);
server = spawn(process.execPath, [serverEntry], {
  stdio: 'inherit',
  env: {
    ...baseEnv,
    ...dbEnv,
    NODE_ENV: 'production',
    PORT: String(port),
    JWT_SECRET: jwtSecret,
    JWT_EXPIRES_IN: '1h',
    BCRYPT_ROUNDS: '4',
    LOG_LEVEL: 'warn',
    WEB_DIST_DIR: webDist,
    CORS_ORIGINS: origin,
    APP_URL: origin,
    INVITE_DELIVERY: 'disabled',
    DEMO_MODE: values.demo ? 'true' : 'false',
    DEMO_PROTECTED_EMAILS: values.demo ? DEMO_ACCOUNTS.join(',') : '',
  },
});
server.on('exit', (code) => {
  if (!stopping) {
    console.error(`[stack:${name}] server exited unexpectedly (code ${code})`);
    void stop(1);
  }
});
