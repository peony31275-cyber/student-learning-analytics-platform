import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

const base = {
  DATABASE_URL: 'postgresql://localhost/env_test',
  JWT_SECRET: 'x'.repeat(48),
};

describe('environment validation for activation invites', () => {
  it('turns invites off unless a delivery channel is configured', () => {
    expect(parseEnv({ ...base, NODE_ENV: 'production' }).INVITE_DELIVERY).toBe('disabled');
    expect(parseEnv({ ...base, NODE_ENV: 'development' }).INVITE_DELIVERY).toBe('disabled');
  });

  it('refuses to start in production with the development-only link delivery', () => {
    expect(() =>
      parseEnv({ ...base, NODE_ENV: 'production', INVITE_DELIVERY: 'dev-link' }),
    ).toThrow(
      /INVITE_DELIVERY: dev-link exposes activation links and is not allowed in production/,
    );
  });

  it('allows the link delivery for local development and tests', () => {
    expect(
      parseEnv({ ...base, NODE_ENV: 'development', INVITE_DELIVERY: 'dev-link' }).INVITE_DELIVERY,
    ).toBe('dev-link');
  });

  it('rejects unknown delivery modes', () => {
    expect(() => parseEnv({ ...base, INVITE_DELIVERY: 'sms' })).toThrow(/INVITE_DELIVERY/);
  });
});

describe('environment validation for the public demo mode', () => {
  it('is off unless explicitly enabled, and "false" really means off', () => {
    expect(parseEnv(base).DEMO_MODE).toBe(false);
    expect(parseEnv({ ...base, DEMO_MODE: 'false' }).DEMO_MODE).toBe(false);
    expect(parseEnv({ ...base, DEMO_MODE: '0' }).DEMO_MODE).toBe(false);
  });

  it('parses the protected account list (trimmed, lower-cased, blanks dropped)', () => {
    const e = parseEnv({
      ...base,
      DEMO_MODE: 'true',
      DEMO_PROTECTED_EMAILS: ' Admin@Riverside.edu , teacher1@riverside.edu,, ',
    });
    expect(e.DEMO_MODE).toBe(true);
    expect(e.DEMO_PROTECTED_EMAILS).toEqual(['admin@riverside.edu', 'teacher1@riverside.edu']);
  });

  it('refuses to start in demo mode without a list of accounts to protect', () => {
    expect(() => parseEnv({ ...base, DEMO_MODE: 'true' })).toThrow(
      /DEMO_PROTECTED_EMAILS: list the shared demo accounts/,
    );
    expect(() => parseEnv({ ...base, DEMO_MODE: 'true', DEMO_PROTECTED_EMAILS: ' , ' })).toThrow(
      /DEMO_PROTECTED_EMAILS/,
    );
  });

  it('rejects values that are not a boolean', () => {
    expect(() => parseEnv({ ...base, DEMO_MODE: 'maybe' })).toThrow(/DEMO_MODE/);
  });
});
