import { expect, test } from '@playwright/test';
import { ACCOUNTS, apiAs, getData, signIn } from '../support/app.js';

test('a student cannot reach staff screens or other students, in the UI or the API', async ({
  page,
  baseURL,
}) => {
  const admin = await apiAs(baseURL!, ACCOUNTS.admin);
  const students = await getData<{ id: string; userId: string | null }[]>(
    admin,
    '/api/v1/students?pageSize=100',
  );
  await signIn(page, ACCOUNTS.student1);
  const me = (await (await page.request.get('/api/v1/auth/me')).json()).data.user;
  const other = students.find((s) => s.id !== me.studentId)!;

  for (const path of [
    '/dashboard',
    '/students',
    `/students/${other.id}`,
    '/alerts',
    '/admin/users',
    '/admin/settings',
  ]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/me$/);
  }

  const api = page.request;
  expect((await api.get('/api/v1/students')).status()).toBe(403);
  expect((await api.get('/api/v1/risk-alerts')).status()).toBe(403);
  expect((await api.get('/api/v1/users')).status()).toBe(403);
  expect((await api.get(`/api/v1/students/${other.id}`)).status()).toBe(404);
  expect((await api.get(`/api/v1/students/${other.id}/risk`)).status()).toBe(404);
  expect((await api.patch('/api/v1/school', { data: { name: 'Hacked' } })).status()).toBe(403);
  await admin.dispose();
});
