import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSignOut } from '../components/Layout';
import { Card, EmptyState, Field, FormError, PageHeader } from '../components/ui';
import { type SessionEnd, useAuth } from '../hooks/useAuth';
import { api } from '../services/api';

export function AccountPage() {
  const { user, endSession } = useAuth();
  const signOut = useSignOut();
  const navigate = useNavigate();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '' });
  // Shared demo logins are published, so the server refuses to change their password.
  const locked = user?.demo?.protectedAccount === true;
  const change = useMutation({
    mutationFn: () => api.auth.changePassword(form.currentPassword, form.newPassword),
    onSuccess: () => {
      // The server ended every session, this one included: sign in again.
      const end: SessionEnd = { notice: 'password-changed', email: user?.email };
      endSession(end);
      navigate('/login', { replace: true, state: end });
    },
  });
  return (
    <>
      <PageHeader
        title="Account"
        subtitle={user && <span className="break-anywhere">{user.email}</span>}
      />
      <div className="grid grid-2">
        <Card
          title="Change password"
          subtitle="Changing your password signs you out everywhere, including here; then you sign in with the new one."
        >
          <form
            className="stack"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              change.mutate();
            }}
          >
            {locked && (
              <div className="alert-box info">
                This is a shared demo account, so its password cannot be changed in the public demo.
                Everything else works as usual.
              </div>
            )}
            <FormError error={change.error} />
            <Field label="Current password" htmlFor="cp">
              <input
                id="cp"
                type="password"
                autoComplete="current-password"
                className="input"
                disabled={locked}
                value={form.currentPassword}
                onChange={(e) => setForm({ ...form, currentPassword: e.target.value })}
              />
            </Field>
            <Field label="New password" htmlFor="np">
              <input
                id="np"
                type="password"
                autoComplete="new-password"
                className="input"
                disabled={locked}
                value={form.newPassword}
                onChange={(e) => setForm({ ...form, newPassword: e.target.value })}
              />
            </Field>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn btn-primary"
                disabled={locked || change.isPending || !form.currentPassword || !form.newPassword}
              >
                Update password
              </button>
            </div>
          </form>
        </Card>
        <Card title="Session">
          <p className="muted" style={{ marginTop: 0 }}>
            Signed in as {user?.firstName} {user?.lastName} ({user?.role.toLowerCase()}).
          </p>
          <button className="btn" onClick={() => void signOut()}>
            Sign out
          </button>
        </Card>
      </div>
    </>
  );
}

export function NotFoundPage() {
  return (
    <Card>
      <EmptyState title="Page not found">
        <Link to="/">Go home</Link>
      </EmptyState>
    </Card>
  );
}
