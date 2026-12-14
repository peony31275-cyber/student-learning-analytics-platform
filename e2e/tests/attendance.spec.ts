import { expect, test } from '@playwright/test';
import { ACCOUNTS, signIn } from '../support/app.js';

// A date after the seeded term, so no attendance exists for it yet.
const DATE = '2026-11-14';

test('a teacher records attendance for a class date and it is kept', async ({ page }) => {
  await signIn(page, ACCOUNTS.teacher3);
  await page.goto('/courses');
  await page.getByRole('link', { name: 'CS-150' }).click();
  await page.getByRole('tab', { name: 'Attendance' }).click();
  await page.getByLabel('Class date').fill(DATE);
  await expect(page.getByText('Not recorded yet for this date')).toBeVisible();

  const groups = page.getByRole('radiogroup', { name: /^Attendance for / });
  await expect(groups.first()).toBeVisible();
  const count = await groups.count();
  const first = groups.first();
  const second = groups.nth(1);
  const firstName = await first.getAttribute('aria-label');
  await first.getByRole('button', { name: 'Absent' }).click();
  await second.getByRole('button', { name: 'Late' }).click();
  await expect(first.getByRole('button', { name: 'Absent' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Save attendance' }).click();
  await expect(page.getByText(`Attendance saved for ${count} students.`)).toBeVisible();

  await page.reload();
  await page.getByLabel('Class date').fill(DATE);
  await expect(page.getByText('Already recorded for this date; saving updates it')).toBeVisible();
  const reloaded = page.getByRole('radiogroup', { name: firstName! });
  await expect(reloaded.getByRole('button', { name: 'Absent' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(groups.nth(1).getByRole('button', { name: 'Late' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(groups.nth(2).getByRole('button', { name: 'Present' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});
