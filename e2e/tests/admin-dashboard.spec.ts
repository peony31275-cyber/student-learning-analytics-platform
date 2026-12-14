import { expect, test } from '@playwright/test';
import { ACCOUNTS, apiAs, getData, signIn } from '../support/app.js';

test('an admin signs in and sees the school overview, matching the API', async ({
  page,
  baseURL,
}) => {
  await signIn(page, ACCOUNTS.admin);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { level: 1, name: 'School overview' })).toBeVisible();

  const api = await apiAs(baseURL!, ACCOUNTS.admin);
  const overview = await getData<{ students: number; atRiskStudents: number; courses: number }>(
    api,
    '/api/v1/analytics/overview',
  );
  const stat = (label: string) =>
    page.locator('.card', {
      has: page.locator('.stat-label', { hasText: new RegExp(`^${label}$`) }),
    });
  await expect(stat('Students').locator('.stat-value')).toHaveText(String(overview.students));
  await expect(stat('Students')).toContainText(`${overview.courses} courses`);
  await expect(stat('At-risk students').locator('.stat-value')).toHaveText(
    String(overview.atRiskStudents),
  );
  expect(overview.atRiskStudents).toBeGreaterThan(0);

  // Recharts rendered the trend and risk charts.
  await expect(page.locator('.recharts-surface').first()).toBeVisible();

  const nav = page.getByRole('complementary', { name: 'Main navigation' });
  for (const link of ['Dashboard', 'Students', 'Courses', 'Risk alerts', 'Users', 'Settings']) {
    await expect(nav.getByRole('link', { name: link })).toBeVisible();
  }
  await api.dispose();
});
