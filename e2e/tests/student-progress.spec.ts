import { expect, test } from '@playwright/test';
import { ACCOUNTS, signIn } from '../support/app.js';

test('a student sees their own progress with tips, not staff actions', async ({ page }) => {
  await signIn(page, ACCOUNTS.student1);
  await expect(page).toHaveURL(/\/me$/);
  await expect(page.getByRole('heading', { level: 1, name: /^Hi, / })).toBeVisible();
  await expect(page.getByText('Early-warning analysis')).toBeVisible();
  await expect(page.locator('.recharts-surface').first()).toBeVisible();
  // student1 is seeded with a declining record, so the explanation has student tips
  // (written for the student), never the staff "Suggested action" wording.
  await expect(page.getByText(/^Tip: /).first()).toBeVisible();
  await expect(page.getByText('Suggested action')).toHaveCount(0);

  const nav = page.getByRole('complementary', { name: 'Main navigation' });
  await expect(nav.getByRole('link')).toHaveText(['My progress', 'Courses', 'Account']);

  // What the page shows comes from a response without staff-only fields.
  const meRes = await page.request.get('/api/v1/auth/me');
  const { studentId } = (await meRes.json()).data.user;
  const risk = await page.request.get(`/api/v1/students/${studentId}/risk`);
  expect(risk.status()).toBe(200);
  const alerts = (await risk.json()).data as Record<string, unknown>[];
  expect(alerts.length).toBeGreaterThan(0);
  for (const alert of alerts) {
    expect(alert).not.toHaveProperty('note');
    expect(alert).not.toHaveProperty('status');
    expect(alert).not.toHaveProperty('metrics');
  }
});
