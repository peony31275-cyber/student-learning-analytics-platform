/**
 * Stops each stack's PostgreSQL cleanly before Playwright stops the web servers.
 *
 * Playwright tears down global teardown first and the webServer processes last.
 * On Windows it can only force-kill those processes (taskkill /F), so the
 * stack's own SIGTERM handler never runs, and a force-killed postmaster can
 * leave a worker process that keeps the port open. `pg_ctl stop` asks the
 * server to shut down, which ends every PostgreSQL process on all platforms.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { STACKS, dataDirFor } from './stacks.js';

// The platform package that embedded-postgres installed (exports binary paths).
const platform = process.platform === 'win32' ? 'windows' : process.platform;
const binaries = (await import(`@embedded-postgres/${platform}-${process.arch}`)) as {
  pg_ctl: string;
};

export default function globalTeardown() {
  for (const { name } of STACKS) {
    const dataDir = dataDirFor(name);
    if (!existsSync(`${dataDir}/postmaster.pid`)) continue; // not running
    const r = spawnSync(binaries.pg_ctl, ['stop', '-D', dataDir, '-m', 'fast', '-w', '-t', '30'], {
      encoding: 'utf8',
    });
    if (r.status !== 0) {
      console.warn(`[teardown] pg_ctl stop for "${name}" exited ${r.status}: ${r.stderr.trim()}`);
    }
  }
}
