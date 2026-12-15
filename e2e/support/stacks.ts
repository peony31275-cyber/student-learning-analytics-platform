import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The two local stacks the suite runs against (see playwright.config.ts). */
export const STACKS = [
  { name: 'app', port: 4100, pgPort: 5435, demo: false },
  { name: 'demo', port: 4101, pgPort: 5436, demo: true },
] as const;
export type Stack = (typeof STACKS)[number];

export const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Each stack's throwaway PostgreSQL cluster (git-ignored, recreated every run). */
export const dataDirFor = (name: string) => path.join(e2eDir, `.pgdata-${name}`);
