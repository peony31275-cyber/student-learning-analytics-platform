import { type APIRequestContext, type Page, expect, request } from '@playwright/test';

/** Published demo password of the seeded accounts (server/prisma/seed.ts). */
export const PASSWORD = 'Password123';

export const ACCOUNTS = {
  admin: 'admin@riverside.edu',
  teacher1: 'teacher1@riverside.edu', // MATH-201, MATH-310
  teacher2: 'teacher2@riverside.edu', // SCI-220, SCI-305
  teacher3: 'teacher3@riverside.edu', // ENG-210, CS-150
  student1: 'student1@riverside.edu',
} as const;

/** Signs in through the login form, as a user would. */
export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

/** A signed-in API client for setting up or checking data outside the UI. */
export async function apiAs(baseURL: string, email: string): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL });
  const res = await api.post('/api/v1/auth/login', { data: { email, password: PASSWORD } });
  expect(res.status(), `API login as ${email}`).toBe(200);
  return api;
}

/** GET a paginated or plain `data` payload from the API. */
export async function getData<T>(api: APIRequestContext, path: string): Promise<T> {
  const res = await api.get(path);
  expect(res.status(), `GET ${path}`).toBe(200);
  return ((await res.json()) as { data: T }).data;
}
