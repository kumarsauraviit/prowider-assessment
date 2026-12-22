'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';

type LoginResponse = {
  user: { id: string; name: string; email: string; role: string; createdAt: string };
};

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setSubmitting(true);
    try {
      await api<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      router.push('/dashboard');
      router.refresh();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to sign in.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="stack narrow">
      <header className="page-header">
        <div>
          <p className="eyebrow">Account · Sign in</p>
          <h1>Sign in to Prowider</h1>
          <p className="lede">
            Use your email and password to open your account, manage your profile and test the BullMQ
            email service.
          </p>
        </div>
      </header>

      <section className="card">
        <form className="form-grid" onSubmit={handleSubmit} noValidate>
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
          <label className="full">
            Password
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              maxLength={200}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Your password"
              required
            />
          </label>
          <div className="form-actions full">
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? 'Signing in…' : 'Sign in'}
            </button>
            <span className="hint">
              New here? <Link href="/register">Create an account</Link>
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
