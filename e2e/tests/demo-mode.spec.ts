import { expect, test } from '@playwright/test';
import { ACCOUNTS, PASSWORD, signIn } from '../support/app.js';

// Runs against the DEMO_MODE stack (project "demo" in playwright.config.ts).

test('shared demo accounts are locked, with explanations, and the server enforces it', async ({
  page,
}) => {
  await signIn(page, ACCOUNTS.admin);

  await page.goto('/account');
  await expect(page.getByText(/This is a shared demo account/)).toBeVisible();
  await expect(page.getByLabel('Current password')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Update password' })).toBeDisabled();
  // Bypassing the UI does not help.
  const change = await page.request.patch('/api/v1/auth/password', {
    data: { currentPassword: PASSWORD, newPassword: 'Changed4567' },
  });
  expect(change.status()).toBe(403);
  expect((await change.json()).error.code).toBe('DEMO_RESTRICTED');

  await page.goto('/admin/users');
  const teacherRow = page.getByRole('row').filter({ hasText: ACCOUNTS.teacher1 });
  await expect(teacherRow.getByText('Demo account')).toBeVisible();
  await expect(teacherRow.getByRole('button', { name: 'Disable' })).toHaveCount(0);

  await page.goto('/admin/settings');
  await expect(page.getByText(/Public demo: these settings are read-only/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save and recalculate' })).toBeDisabled();
  const school = await page.request.patch('/api/v1/school', {
    data: { name: 'Renamed by visitor' },
  });
  expect(school.status()).toBe(403);
});

test('the everyday teacher workflow still works in the demo', async ({ page }) => {
  await signIn(page, ACCOUNTS.teacher1);
  await page.goto('/courses');
  await page.getByRole('link', { name: 'MATH-310' }).click();
  await page.getByRole('tab', { name: 'Gradebook' }).click();
  await page.getByRole('button', { name: 'Quiz 2' }).click();

  // A graded assessment cannot be deleted in the demo; grading still works.
  const del = page.getByRole('button', { name: 'Delete' });
  await expect(del).toBeDisabled();
  await expect(del).toHaveAttribute('title', /only assessments without grades/);

  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('spinbutton') })
    .first();
  await row.getByRole('combobox').selectOption('SUBMITTED');
  await row.getByRole('spinbutton').fill('9');
  await page.getByRole('button', { name: 'Save grades' }).click();
  await expect(page.getByText(/^Saved: \d+ new, \d+ updated\./)).toBeVisible();
});
