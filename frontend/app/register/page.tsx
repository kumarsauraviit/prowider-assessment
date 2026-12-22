'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';

type RegisterResponse = {
  user: { id: string; name: string; email: string; role: string; createdAt: string };
  message: string;
  emailQueued: boolean;
};

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!name.trim()) return setError('Please enter your name.');
    if (!email.trim()) return setError('Please enter your email address.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirm) return setError('Passwords do not match.');
    setSubmitting(true);
    try {
      await api<RegisterResponse>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), email: email.trim(), password }),
      });
      router.push('/dashboard');
      router.refresh();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to create your account.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="stack narrow">
      <header className="page-header">
        <div>
          <p className="eyebrow">Account · Create account</p>
          <h1>Create your Prowider account</h1>
          <p className="lede">
            Your account is stored in PostgreSQL. When you register, a welcome email is queued through
            BullMQ and delivered in the background using the configured SMTP server.
          </p>
        </div>
      </header>

      <section className="card">
        <form className="form-grid" onSubmit={handleSubmit} noValidate>
          <label className="full">
            Name
            <input
              type="text"
              value={name}
              autoComplete="name"
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Asha Sharma"
              required
            />
          </label>
          <label className="full">
            Email address
            <input
              type="email"
              value={email}
              autoComplete="email"
              maxLength={254}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              required
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              autoComplete="new-password"
              minLength={8}
              maxLength={200}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              required
            />
          </label>
          <label>
            Confirm password
            <input
              type="password"
              value={confirm}
              autoComplete="new-password"
              minLength={8}
              maxLength={200}
              onChange={(event) => setConfirm(event.target.value)}
              placeholder="Repeat your password"
              required
            />
          </label>
          <div className="form-actions full">
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? 'Creating account…' : 'Create account'}
            </button>
            <span className="hint">
              Already registered? <Link href="/login">Sign in</Link>
            </span>
          </div>
        </form>
        {error ? (
          <p className="status-message error" role="alert">
            {error}
          </p>
        ) : null}
      </section>
    </div>
  );
}
