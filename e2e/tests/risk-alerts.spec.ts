import { expect, test } from '@playwright/test';
import { ACCOUNTS, signIn } from '../support/app.js';

const NOTE = 'Met with the student; weekly check-ins agreed.';

test('a teacher recalculates risk, reads the explanation and acknowledges an alert', async ({
  page,
}) => {
  await signIn(page, ACCOUNTS.teacher2);
  await page
    .getByRole('complementary', { name: 'Main navigation' })
    .getByRole('link', { name: 'Risk alerts' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Risk alerts' })).toBeVisible();

  await page.getByRole('button', { name: 'Recalculate now' }).click();
  await expect(page.getByText(/^Evaluated \d+ enrollments in 2 course\(s\)/)).toBeVisible();

  // Each alert is a card inside the list card. Default filters: open, high risk only,
  // and a teacher only ever sees alerts for their own courses.
  const alerts = page.locator('section.card div.card');
  await expect(alerts.first()).toBeVisible();
  await expect(alerts.filter({ hasNotText: /SCI-220|SCI-305/ })).toHaveCount(0);

  // Pin one alert by student and course, since the list changes as we act on it.
  const first = alerts.first();
  const student = (await first.getByRole('link').innerText()).trim();
  const course = (await first.locator('.subtle').first().innerText()).split(' · ')[0]!;
  const alert = alerts
    .filter({ has: page.getByRole('link', { name: student, exact: true }) })
    .filter({ hasText: course });
  await expect(alert).toContainText('open');

  await alert.getByRole('button', { name: 'Why?' }).click();
  await expect(alert.getByText(/^Suggested action: /).first()).toBeVisible();
  await expect(alert.getByText(/^\+\d+ pts/).first()).toBeVisible();

  await alert.getByLabel('Notes').fill(NOTE);
  await alert.getByRole('button', { name: 'Acknowledge' }).click();
  await expect(alert).toHaveCount(0); // no longer an open alert

  await page.getByLabel('Status').selectOption('ACKNOWLEDGED');
  await expect(alert).toContainText(`${course} · acknowledged`);

  // Recalculating keeps the teacher's acknowledgement and note (the risk did not escalate).
  await page.getByRole('button', { name: 'Recalculate now' }).click();
  await expect(page.getByText(/^Evaluated \d+ enrollments/)).toBeVisible();
  await expect(alert).toContainText(`${course} · acknowledged`);

  // Both survive a fresh load from the server (filters live in the URL).
  await page.reload();
  await expect(page.getByLabel('Status')).toHaveValue('ACKNOWLEDGED');
  await alert.getByRole('button', { name: 'Why?' }).click();
  await expect(alert.getByLabel('Notes')).toHaveValue(NOTE);
});
