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

  // Seeded classes pool far more than five scores, so the class-average line stays.
  const progress = await page.request.get(`/api/v1/analytics/students/${studentId}/progress`);
  const { timeline } = (await progress.json()).data as {
    timeline: { classAverage: number | null }[];
  };
  expect(timeline.length).toBeGreaterThan(0);
  expect(timeline.every((t) => t.classAverage !== null)).toBe(true);

  // Teachers' sign-in emails and attendance notes stay with staff.
  const courses = (await (await page.request.get('/api/v1/courses')).json()).data as {
    teacher: Record<string, unknown>;
  }[];
  expect(courses.length).toBeGreaterThan(0);
  for (const course of courses) expect(course.teacher).not.toHaveProperty('email');
  const attendance = await page.request.get(`/api/v1/students/${studentId}/attendance`);
  const marks = (await attendance.json()).data as Record<string, unknown>[];
  expect(marks.length).toBeGreaterThan(0);
  for (const mark of marks) expect(mark).not.toHaveProperty('note');
});
