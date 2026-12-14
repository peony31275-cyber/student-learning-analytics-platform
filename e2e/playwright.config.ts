import { defineConfig, devices } from '@playwright/test';
import { STACKS, type Stack } from './support/stacks.js';

/**
 * End-to-end tests run only against two local stacks that Playwright starts
 * (support/stack.ts): each has its own fresh embedded PostgreSQL, the
 * deterministic seed and the production build. Never the live demo or Neon.
 *
 *   app   http://localhost:4100  normal mode
 *   demo  http://localhost:4101  DEMO_MODE=true (public-demo restrictions)
 *
 * Build first (npm run build), then: npm run test:e2e
 * Without Playwright's bundled Chromium, use an installed browser:
 *   E2E_CHANNEL=msedge npm run test:e2e   (or chrome)
 */
const url = (port: number) => `http://localhost:${port}`;
const [APP, DEMO] = STACKS;

const webServer = (s: Stack) => ({
  command: `npx tsx support/stack.ts --name ${s.name} --port ${s.port} --pg-port ${s.pgPort}${s.demo ? ' --demo' : ''}`,
  url: `${url(s.port)}/api/health`,
  // Always a fresh stack: never attach to something already listening on the port.
  reuseExistingServer: false,
  timeout: 180_000,
  // Lets stack.ts stop PostgreSQL itself on Linux/macOS (Windows can only force-kill).
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
  stdout: 'pipe' as const,
  stderr: 'pipe' as const,
});

export default defineConfig({
  testDir: './tests',
  // One worker: the tests of a project share its database.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }], ['github']]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    ...(process.env.E2E_CHANNEL && { channel: process.env.E2E_CHANNEL }),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'app', testIgnore: /demo-mode\.spec\.ts/, use: { baseURL: url(APP.port) } },
    { name: 'demo', testMatch: /demo-mode\.spec\.ts/, use: { baseURL: url(DEMO.port) } },
  ],
  webServer: STACKS.map(webServer),
  // Runs before the web servers are stopped: shuts each PostgreSQL down cleanly.
  globalTeardown: './support/global-teardown.ts',
});
