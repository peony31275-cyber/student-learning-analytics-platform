import { expect, test } from '@playwright/test';
import { ACCOUNTS, apiAs, getData, signIn } from '../support/app.js';

test('a teacher updates a grade in the gradebook and it is saved and re-scored', async ({
  page,
  baseURL,
}) => {
  await signIn(page, ACCOUNTS.teacher1);
  await page.goto('/courses');
  await page.getByRole('link', { name: 'MATH-201' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /MATH-201/ })).toBeVisible();
  await page.getByRole('tab', { name: 'Gradebook' }).click();
  await page.getByRole('button', { name: 'Homework 4' }).click();
  await expect(page.getByText('Gradebook · Homework 4')).toBeVisible();

  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('spinbutton') })
    .first();
  const student = (await row.getByRole('cell').first().innerText()).trim(); // "Last, First"
  await row.getByRole('combobox').selectOption('SUBMITTED');
  await row.getByRole('spinbutton').fill('19.5');
  await page.getByRole('button', { name: 'Save grades' }).click();
  await expect(
    page.getByText(/^Saved: \d+ new, \d+ updated\. Risk levels recalculated\.$/),
  ).toBeVisible();

  // Persisted: a fresh load of the gradebook shows the new score for that student.
  await page.reload();
  await page.getByRole('button', { name: 'Homework 4' }).click();
  const sameRow = page.getByRole('row').filter({ hasText: student });
  await expect(sameRow.getByRole('spinbutton')).toHaveValue('19.5');

  // The change is in the grade history with the teacher's update.
  const api = await apiAs(baseURL!, ACCOUNTS.teacher1);
  const course = (
    await getData<{ id: string; code: string }[]>(api, '/api/v1/courses?pageSize=50')
  ).find((c) => c.code === 'MATH-201')!;
  const assessments = await getData<{ id: string; title: string }[]>(
    api,
    `/api/v1/courses/${course.id}/assessments`,
  );
  const hw4 = assessments.find((a) => a.title === 'Homework 4')!;
  const book = await getData<{
    rows: { student: { lastName: string; firstName: string }; gradeId: string; score: number }[];
  }>(api, `/api/v1/assessments/${hw4.id}/grades`);
  const graded = book.rows.find(
    (r) => `${r.student.lastName}, ${r.student.firstName}` === student,
  )!;
  expect(graded.score).toBe(19.5);
  const history = await getData<{ newScore: number }[]>(
    api,
    `/api/v1/grades/${graded.gradeId}/history`,
  );
  expect(history[0]!.newScore).toBe(19.5);
  await api.dispose();
});
