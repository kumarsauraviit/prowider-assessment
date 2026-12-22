'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, formatDate } from '@/lib/api';

type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
};

type EmailItem = {
  id: string;
  to: string;
  subject: string;
  template: string;
  status: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
};

type TestEmailResponse = {
  queued: boolean;
  message: string;
  email: { id: string; to: string; subject: string; status: string };
};

function statusClass(status: string): string {
  if (status === 'SENT') return 'badge good';
  if (status === 'FAILED') return 'badge bad';
  if (status === 'PENDING' || status === 'QUEUED') return 'badge pending';
  return 'badge neutral';
}

export default function AccountPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [emails, setEmails] = useState<EmailItem[]>([]);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [emailMessage, setEmailMessage] = useState('');
  const [emailError, setEmailError] = useState('');

  const loadEmails = useCallback(async () => {
    try {
      const data = await api<{ items: EmailItem[] }>('/api/account/emails');
      setEmails(data.items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace('/login');
        return;
      }
      setEmailError(err instanceof Error ? err.message : 'Unable to load email history.');
    }
  }, [router]);

  useEffect(() => {
    let active = true;
    api<{ user: AuthUser }>('/api/auth/me')
      .then((data) => {
        if (!active) return;
        setUser(data.user);
        return loadEmails();
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          router.replace('/login');
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load your account.');
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [loadEmails, router]);

  async function handleLogout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear the local view even if the session was already removed.
    }
    router.push('/');
    router.refresh();
  }

  async function handleTestEmail() {
    setSending(true);
    setEmailError('');
    setEmailMessage('');
    try {
      const data = await api<TestEmailResponse>('/api/account/test-email', { method: 'POST' });
      setEmailMessage(data.message);
      await loadEmails();
      window.setTimeout(() => {
        void loadEmails();
      }, 2500);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace('/login');
        return;
      }
      setEmailError(err instanceof Error ? err.message : 'Unable to send test email.');
    } finally {
      setSending(false);
    }
  }

  async function handleRetryEmail(id: string) {
    setRetrying(id);
    setEmailError('');
    setEmailMessage('');
    try {
      const data = await api<{ queued: boolean; message: string }>(
        `/api/account/emails/${encodeURIComponent(id)}/retry`,
        { method: 'POST' },
      );
      setEmailMessage(data.message);
      await loadEmails();
      window.setTimeout(() => {
        void loadEmails();
      }, 2500);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace('/login');
        return;
      }
      setEmailError(err instanceof Error ? err.message : 'Unable to retry email.');
    } finally {
      setRetrying(null);
    }
  }

  if (checking) {
    return (
      <div className="stack narrow">
        <section className="card">
          <p className="muted">Loading your account…</p>
        </section>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="stack narrow">
        <section className="card">
          <h2>Account unavailable</h2>
          <p>{error || 'Please sign in to view your account.'}</p>
          <p>
            <Link href="/login">Sign in</Link> or <Link href="/register">create an account</Link>.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Account · Profile and email service</p>
          <h1>My account</h1>
          <p className="lede">
            Signed in as <strong>{user.email}</strong>. Emails are stored in PostgreSQL and delivered in the
            background by a BullMQ worker connected to Redis.
          </p>
        </div>
        <div className="header-actions">
          <button type="button" onClick={() => void loadEmails()}>
            Refresh emails
          </button>
          <button type="button" onClick={handleLogout}>
            Sign out
          </button>
        </div>
      </header>

      <div className="grid-two">
        <section className="card">
          <h2>Profile</h2>
          <div className="profile-list">
            <div>
              <span>Name</span>
              <strong>{user.name}</strong>
            </div>
            <div>
              <span>Email</span>
              <strong>{user.email}</strong>
            </div>
            <div>
              <span>Role</span>
              <strong>{user.role}</strong>
            </div>
            <div>
              <span>Member since</span>
              <strong>{formatDate(user.createdAt)}</strong>
            </div>
          </div>
        </section>

        <section className="card">
          <h2>Email service</h2>
          <p>
            Registration queues a welcome email. You can also queue a test email to yourself; the BullMQ
            worker sends it over SMTP in the background.
          </p>
          <div className="button-row">
            <button type="button" className="primary" onClick={handleTestEmail} disabled={sending}>
              {sending ? 'Queueing test email…' : 'Send test email'}
            </button>
          </div>
          {emailMessage ? (
            <p className="status-message success" role="status">
              {emailMessage}
            </p>
          ) : null}
          {emailError ? (
            <p className="status-message error" role="alert">
              {emailError}
            </p>
          ) : null}
        </section>
      </div>

      <section className="card">
        <h2>Email delivery history</h2>
        <p className="muted">
          Recent jobs for your account. Status is updated by the BullMQ worker after each delivery attempt.
        </p>
        {emails.length === 0 ? (
          <p>No emails have been queued for this account yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subject</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Created</th>
                  <th>Sent</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {emails.map((email) => (
                  <tr key={email.id}>
                    <td>
                      <strong>{email.subject}</strong>
                      <div className="hint">{email.to}</div>
                      {email.lastError ? <div className="hint">{email.lastError}</div> : null}
                    </td>
                    <td>{email.template}</td>
                    <td>
                      <span className={statusClass(email.status)}>{email.status}</span>
                    </td>
                    <td>{email.attempts}</td>
                    <td>{formatDate(email.createdAt)}</td>
                    <td>{email.sentAt ? formatDate(email.sentAt) : '—'}</td>
                    <td>
                      {email.status === 'FAILED' ? (
                        <button
                          type="button"
                          onClick={() => handleRetryEmail(email.id)}
                          disabled={retrying === email.id}
                        >
                          {retrying === email.id ? 'Retrying…' : 'Retry'}
                        </button>
                      ) : (
                        <span className="hint">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
