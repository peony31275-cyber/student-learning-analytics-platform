import { expect, test } from '@playwright/test';
import { ACCOUNTS, apiAs, getData, signIn } from '../support/app.js';

type Row = { id: string; firstName: string; lastName: string };

test('a teacher sees only their own students and cannot open anyone else', async ({
  page,
  baseURL,
}) => {
  // Fixture: the seed puts every student in one course of each teacher, so create a
  // student who takes only teacher3's CS-150 and is therefore outside teacher1's scope.
  const admin = await apiAs(baseURL!, ACCOUNTS.admin);
  const courses = await getData<{ id: string; code: string }[]>(
    admin,
    '/api/v1/courses?pageSize=50',
  );
  const cs150 = courses.find((c) => c.code === 'CS-150')!;
  const created = await admin.post('/api/v1/students', {
    data: {
      studentNumber: 'E2E-SCOPE-1',
      firstName: 'Outside',
      lastName: 'Scopewell',
      gradeLevel: 10,
      courseIds: [cs150.id],
    },
  });
  expect(created.status()).toBe(201);
  const outsider = ((await created.json()) as { data: Row }).data;

  // The API agrees: teacher3 can find the student, teacher1 cannot.
  const teacher1 = await apiAs(baseURL!, ACCOUNTS.teacher1);
  const teacher3 = await apiAs(baseURL!, ACCOUNTS.teacher3);
  const search = (api: typeof teacher1) =>
    getData<Row[]>(api, '/api/v1/students?search=Scopewell').then((r) => r.map((s) => s.id));
  expect(await search(teacher3)).toEqual([outsider.id]);
  expect(await search(teacher1)).toEqual([]);
  const own = (await getData<Row[]>(teacher1, '/api/v1/students?pageSize=1'))[0]!;

  await signIn(page, ACCOUNTS.teacher1);
  await expect(page.getByRole('heading', { level: 1, name: 'My classes' })).toBeVisible();
  await page
    .getByRole('complementary', { name: 'Main navigation' })
    .getByRole('link', { name: 'Students' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Students' })).toBeVisible();
  const listed = page.locator('tbody tr').getByRole('link');
  await expect(listed.first()).toBeVisible();

  await page.getByLabel('Search students').fill('Scopewell');
  await expect(page.getByText('No students match these filters')).toBeVisible();
  await expect(listed).toHaveCount(0);

  // Open one of the teacher's own students.
  await page.getByLabel('Search students').fill(own.lastName);
  await listed
    .filter({ hasText: `${own.lastName}, ${own.firstName}` })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/students/${own.id}$`));
  await expect(
    page.getByRole('heading', { level: 1, name: `${own.firstName} ${own.lastName}` }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Early-warning analysis' })).toBeVisible();

  // Typing the outsider's id into the URL shows "not found", not their record.
  await page.goto(`/students/${outsider.id}`);
  await expect(page.getByRole('alert')).toContainText('Student not found');
  await expect(page.getByRole('heading', { name: 'Outside Scopewell' })).toHaveCount(0);

  await Promise.all([admin.dispose(), teacher1.dispose(), teacher3.dispose()]);
});
