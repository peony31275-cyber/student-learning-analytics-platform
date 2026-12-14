import { expect, test } from '@playwright/test';
import { ACCOUNTS, PASSWORD, signIn } from '../support/app.js';

test('protected pages send a signed-out visitor to login, then back where they were going', async ({
  page,
}) => {
  await page.goto('/students');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill(ACCOUNTS.teacher1);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/students$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Students' })).toBeVisible();
});

test('signing out ends the session in the browser and on the server', async ({ page }) => {
  await signIn(page, ACCOUNTS.teacher1);
  await expect(page.getByRole('heading', { level: 1, name: 'My classes' })).toBeVisible();
  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.name === 'sla_token')!;
  expect(session.httpOnly).toBe(true);
  expect(session.sameSite).toBe('Lax');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.context().cookies()).find((c) => c.name === 'sla_token')).toBeUndefined();
  expect((await page.request.get('/api/v1/auth/me')).status()).toBe(401);

  for (const path of ['/dashboard', '/students', '/alerts', '/account']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login$/);
  }
  // Going back does not bring the signed-in pages back.
  await page.goBack();
  await expect(page).toHaveURL(/\/login$/);
});

test('a wrong password is refused with a message and no session', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ACCOUNTS.teacher1);
  await page.getByLabel('Password').fill('not-the-password1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid email or password')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.context().cookies()).find((c) => c.name === 'sla_token')).toBeUndefined();
});
