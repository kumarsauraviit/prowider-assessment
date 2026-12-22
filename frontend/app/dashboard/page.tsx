'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ProviderSection } from '@/components/ProviderSection';
import { api, formatDate } from '@/lib/api';
import { connectDashboard } from '@/lib/realtime';
import type { DashboardStats, ProviderListResponse, ProviderSummary } from '@/lib/types';

export default function DashboardPage() {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState('Connecting…');
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(() => {
    setRefreshToken((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    setError('');
    Promise.all([
      api<DashboardStats>('/api/dashboard/stats'),
      api<ProviderListResponse>('/api/providers?limit=100&sort=name'),
    ])
      .then(([statsData, providerData]) => {
        if (!active) return;
        setStats(statsData);
        setProviders(providerData.items);
        setLastUpdated(new Date().toISOString());
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load the dashboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refreshToken]);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let disposed = false;

    connectDashboard({
      admin: true,
      onUpdate: () => {
        if (refreshTimer.current) clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(() => reload(), 150);
      },
      onConnection: setConnection,
    })
      .then((disconnect) => {
        if (disposed) disconnect();
        else cleanup = disconnect;
      })
      .catch(() => setConnection('Unavailable'));

    return () => {
      disposed = true;
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      cleanup?.();
    };
  }, [reload]);

  return (
    <div className="stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Feature 3 &amp; 4 · Live dashboard</p>
          <h1>Provider dashboard</h1>
          <p className="lede">
            All providers from the database. New assignments and subscription payments appear automatically
            without refreshing the page.
          </p>
        </div>
        <div className="header-actions">
          <span className={`connection ${connection === 'Live' ? 'live' : ''}`}>
            <span className="dot" /> {connection}
          </span>
          <button type="button" onClick={reload}>
            Refresh now
          </button>
        </div>
      </header>

      <div className="stat-grid">
        <div className="stat-card">
          <span>Total enquiries</span>
          <strong>{stats?.total ?? '—'}</strong>
        </div>
        <div className="stat-card">
          <span>Registered (3 providers)</span>
          <strong>{stats?.registered ?? '—'}</strong>
        </div>
        <div className="stat-card">
          <span>Pending allocation</span>
          <strong>{stats?.pending ?? '—'}</strong>
        </div>
        <div className="stat-card">
          <span>This month</span>
          <strong>{stats?.thisMonth ?? '—'}</strong>
        </div>
      </div>

      {lastUpdated ? (
        <p className="muted small">Last updated {formatDate(lastUpdated)}</p>
      ) : null}
      {error ? (
        <p className="status-message error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && providers.length === 0 ? <p className="muted">Loading providers…</p> : null}

      {providers.map((provider) => (
        <ProviderSection
          key={provider.id}
          provider={provider}
          refreshToken={refreshToken}
          onProviderChange={reload}
        />
      ))}
    </div>
  );
}
