'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { TestToolsPanel } from '@/components/TestToolsPanel';
import { ApiError, api } from '@/lib/api';
import type { NotificationList } from '@/lib/types';

const STORAGE_KEY = 'prowider-test-tools-key';

export default function TestToolsPage() {
  const [input, setInput] = useState('');
  const [testKey, setTestKey] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');

  async function validate(candidate: string, fromStorage = false) {
    setChecking(true);
    setError('');
    try {
      await api<NotificationList>('/api/test-tools/notifications', { testKey: candidate });
      if (!fromStorage) sessionStorage.setItem(STORAGE_KEY, candidate);
      setTestKey(candidate);
    } catch (err) {
      if (fromStorage) sessionStorage.removeItem(STORAGE_KEY);
      if (err instanceof ApiError && err.status === 401) {
        setError(
          'Invalid test tools key. It must exactly match TEST_TOOLS_KEY on the backend — the value in backend/.env for local development, or the value passed to Docker Compose. Do not include "TEST_TOOLS_KEY=".',
        );
      } else if (err instanceof ApiError && err.status === 503) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to verify the test tools key.');
      }
      setTestKey(null);
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    if (!saved) {
      setChecking(false);
      return;
    }
    void validate(saved, true);
    // Runs once on mount to restore a key stored for this browser tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = input.trim();
    if (!candidate) {
      setError('Enter the test tools key.');
      return;
    }
    void validate(candidate);
  }

  function lock() {
    sessionStorage.removeItem(STORAGE_KEY);
    setTestKey(null);
    setInput('');
    setError('');
  }

  return (
    <div className="stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Feature 5, 7 &amp; 8 · Protected testing panel</p>
          <h1>Test tools</h1>
          <p className="lede">
            Test lead generation, payment signature handling, quotas, pending allocations and notification
            retries without Postman. This area requires the server-side test tools key.
          </p>
        </div>
      </header>

      {checking ? (
        <section className="card">
          <p className="muted">Checking access…</p>
        </section>
      ) : testKey ? (
        <TestToolsPanel testKey={testKey} onLock={lock} />
      ) : (
        <section className="card gate-card">
          <h2>Restricted area</h2>
          <p>
            Test tools can activate subscriptions and reset quotas, so ordinary visitors cannot use them.
            Enter the test tools key configured on the server (the <code>x-test-tools-key</code> header is
            checked on every test-tools API request).
          </p>
          <form className="key-form" onSubmit={unlock}>
            <label>
              Test tools key
              <input
                type="password"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Enter TEST_TOOLS_KEY"
                autoComplete="off"
                required
              />
            </label>
            <button type="submit" className="primary" disabled={checking}>
              {checking ? 'Checking…' : 'Unlock test tools'}
            </button>
          </form>
          {error ? (
            <p className="status-message error" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      )}
    </div>
  );
}
