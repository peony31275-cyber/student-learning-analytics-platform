import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../src/App';
import { AuthProvider } from '../src/hooks/useAuth';
import { SettingsPage, UsersPage } from '../src/pages/AdminPages';
import { AccountPage } from '../src/pages/MiscPages';
import type { AdminUser, RiskConfig, SessionUser } from '../src/types/api';

const json = (status: number, body?: unknown) =>
  Promise.resolve(
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
const pathOf = (input: RequestInfo | URL) => new URL(String(input), 'http://app.test').pathname;

/** Routes requests by "METHOD /path" (under /api/v1); anything unexpected is a 404. */
function mockApi(handlers: Record<string, () => Promise<Response>>) {
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${pathOf(input).replace('/api/v1', '')}`;
    return (
      handlers[key]?.() ?? json(404, { error: { code: 'NOT_FOUND', message: `no mock ${key}` } })
    );
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

function renderPage(element: ReactNode) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/page']}>
          <Routes>
            <Route path="/page" element={element} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

const admin: SessionUser = {
  id: 'u-admin',
  email: 'admin@riverside.edu',
  role: 'ADMIN',
  firstName: 'Avery',
  lastName: 'Admin',
  schoolId: 's1',
  teacherId: null,
  studentId: null,
  mustChangePassword: false,
};
const demo = (enabled: boolean, protectedAccount: boolean) => ({ enabled, protectedAccount });
const me = (user: SessionUser) => () => json(200, { data: { user } });

const tier = { enabled: true, warn: 70, critical: 55, warnPoints: 15, criticalPoints: 30 };
const riskConfig: RiskConfig = {
  levels: { medium: 25, high: 50 },
  recentWindow: 3,
  minGradedAssessments: 2,
  minAttendanceSessions: 4,
  rules: {
    recentPerformance: tier,
    decliningTrend: { ...tier, warn: 10, critical: 20 },
    attendance: tier,
    completion: tier,
  },
};
const settingsApi = (user: SessionUser) => ({
  'GET /auth/me': me(user),
  'GET /school': () =>
    json(200, {
      data: {
        id: 's1',
        name: 'Riverside High',
        timezone: 'America/New_York',
        counts: { students: 40, teachers: 3, courses: 6 },
      },
    }),
  'GET /settings/risk': () => json(200, { data: riskConfig }),
});

afterEach(() => vi.unstubAllGlobals());

describe('account page in the public demo', () => {
  it('explains that a shared demo account keeps its password, and cannot submit', async () => {
    const fetchMock = mockApi({ 'GET /auth/me': me({ ...admin, demo: demo(true, true) }) });
    renderPage(<AccountPage />);

    expect(await screen.findByText(/shared demo account/)).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toBeDisabled();
    expect(screen.getByLabelText('New password')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Update password' })).toBeDisabled();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('leaves the form usable for an account a visitor created', async () => {
    mockApi({ 'GET /auth/me': me({ ...admin, demo: demo(true, false) }) });
    renderPage(<AccountPage />);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Current password'), 'Password123');
    await user.type(screen.getByLabelText('New password'), 'Changed456');
    expect(screen.getByRole('button', { name: 'Update password' })).toBeEnabled();
    expect(screen.queryByText(/shared demo account/)).not.toBeInTheDocument();
  });
});

describe('settings page', () => {
  it('is read-only in the public demo, with an explanation', async () => {
    mockApi(settingsApi({ ...admin, demo: demo(true, true) }));
    renderPage(<SettingsPage />);

    expect(await screen.findByText(/these settings are read-only/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save and recalculate' })).toBeDisabled();
  });

  it('is editable when the server is not in demo mode', async () => {
    mockApi(settingsApi({ ...admin, demo: demo(false, false) }));
    renderPage(<SettingsPage />);

    expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save and recalculate' })).toBeEnabled();
    expect(screen.queryByText(/read-only/)).not.toBeInTheDocument();
  });
});

describe('users page in the public demo', () => {
  const row = (over: Partial<AdminUser>): AdminUser => ({
    id: 'u',
    email: 'x@riverside.edu',
    role: 'TEACHER',
    firstName: 'Test',
    lastName: 'User',
    isActive: true,
    mustChangePassword: false,
    lastLoginAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    teacherProfile: { id: 't', department: 'Math', title: null },
    studentProfile: null,
    ...over,
  });

  it('offers no disable button for shared demo accounts', async () => {
    mockApi({
      'GET /auth/me': me({ ...admin, demo: demo(true, true) }),
      'GET /users': () =>
        json(200, {
          data: [
            row({ id: 'u1', email: 'teacher1@riverside.edu', demoProtected: true }),
            row({ id: 'u2', email: 'visitor@riverside.edu', demoProtected: false }),
          ],
          meta: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
        }),
    });
    renderPage(<UsersPage />);

    expect(await screen.findByText('teacher1@riverside.edu')).toBeInTheDocument();
    expect(screen.getByText('Demo account')).toHaveAttribute(
      'title',
      'Shared demo accounts cannot be disabled in the public demo',
    );
    expect(screen.getAllByRole('button', { name: 'Disable' })).toHaveLength(1);
  });
});
