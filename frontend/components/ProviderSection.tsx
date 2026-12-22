'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, formatDate } from '@/lib/api';
import { startSubscriptionCheckout, type PaymentStatusKind } from '@/lib/payment';
import type { LeadPage, ProviderSummary } from '@/lib/types';

const PAGE_SIZE = 5;

type Props = {
  provider: ProviderSummary;
  refreshToken: number;
  onProviderChange: () => void;
};

export function ProviderSection({ provider, refreshToken, onProviderChange }: Props) {
  const [subscribing, setSubscribing] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<{ text: string; kind: PaymentStatusKind } | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [service, setService] = useState('');
  const [leadPage, setLeadPage] = useState(1);
  const [leads, setLeads] = useState<LeadPage | null>(null);
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadsError, setLeadsError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const params = new URLSearchParams({
      page: String(leadPage),
      limit: String(PAGE_SIZE),
    });
    if (search) params.set('search', search);
    if (service) params.set('service', service);

    setLeadsLoading(true);
    setLeadsError('');
    api<LeadPage>(`/api/providers/${provider.id}/leads?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!active) return;
        if (data.items.length === 0 && data.total > 0 && leadPage > 1) {
          setLeadPage(Math.max(1, Math.ceil(data.total / PAGE_SIZE)));
          return;
        }
        setLeads(data);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setLeadsError(error instanceof Error ? error.message : 'Unable to load leads.');
      })
      .finally(() => {
        if (active) setLeadsLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [provider.id, leadPage, search, service, refreshToken]);

  async function handleSubscribe() {
    if (subscribing) return;
    setSubscribing(true);
    try {
      const result = await startSubscriptionCheckout(provider.id, (text, kind) => {
        setPaymentStatus({ text, kind });
      });
      if (result) onProviderChange();
    } finally {
      setSubscribing(false);
    }
  }

  function applySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(searchInput.trim());
    setLeadPage(1);
  }

  function clearFilters() {
    setSearchInput('');
    setSearch('');
    setService('');
    setLeadPage(1);
  }

  const total = leads?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(search || service);
  const usagePercent = provider.monthlyLimit > 0 ? Math.min(100, (provider.used / provider.monthlyLimit) * 100) : 0;

  return (
    <article className="card provider-card" id={`provider-${provider.id}`}>
      <div className="provider-head">
        <div>
          <h2>
            {provider.name} <span className="muted">#{provider.id}</span>
          </h2>
          <div className="chips">
            {provider.services.map((item) => (
              <span key={item.id} className="chip">
                {item.name}
              </span>
            ))}
          </div>
        </div>
        <div className="badges">
          <span className={provider.active ? 'badge good' : 'badge bad'}>
            {provider.active ? 'Active' : 'Inactive'}
          </span>
          <span
            className={
              provider.subscriptionStatus === 'ACTIVE' ? 'badge good' : 'badge neutral'
            }
          >
            Subscription: {provider.subscriptionStatus ?? 'Unknown'}
          </span>
        </div>
      </div>

      <div className="provider-stats">
        <div>
          <span>Monthly lead quota</span>
          <strong>{provider.monthlyLimit}</strong>
        </div>
        <div>
          <span>Total leads received</span>
          <strong>{provider.totalLeadsReceived}</strong>
        </div>
        <div>
          <span>Used this month</span>
          <strong>
            {provider.used} / {provider.monthlyLimit}
          </strong>
        </div>
        <div>
          <span>Remaining quota</span>
          <strong>{provider.remaining}</strong>
        </div>
      </div>

      <div
        className="quota-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={provider.monthlyLimit}
        aria-valuenow={provider.used}
        aria-label={`${provider.name} monthly quota used`}
      >
        <span style={{ width: `${usagePercent}%` }} />
      </div>

      <div className="subscribe-row">
        <button type="button" className="primary" onClick={handleSubscribe} disabled={subscribing}>
          {subscribing ? 'Processing...' : 'Subscribe / Renew'}
        </button>
        <span className="hint">
          ₹100 (INR) via Razorpay Test Checkout. A successful payment activates the subscription and resets
          this month&apos;s quota.
        </span>
      </div>
      {paymentStatus ? (
        <p className={`status-message ${paymentStatus.kind}`} role="status" aria-live="polite">
          {paymentStatus.text}
        </p>
      ) : null}

      <div className="leads-head">
        <h3>Received leads</h3>
        <form className="inline-filters" onSubmit={applySearch}>
          <input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search customer, mobile, city, description"
            aria-label={`Search leads for ${provider.name}`}
          />
          <select
            value={service}
            onChange={(event) => {
              setService(event.target.value);
              setLeadPage(1);
            }}
            aria-label={`Filter leads for ${provider.name} by service`}
          >
            <option value="">All services</option>
            {provider.services.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <button type="submit">Search</button>
          {hasFilters ? (
            <button type="button" onClick={clearFilters}>
              Clear
            </button>
          ) : null}
        </form>
      </div>

      {leadsError ? <p className="status-message error">{leadsError}</p> : null}
      {!leads && leadsLoading ? <p className="muted">Loading leads…</p> : null}
      {leads && leads.items.length === 0 && !leadsLoading ? (
        <p className="empty">No leads match the current search or filter.</p>
      ) : null}
      {leads && leads.items.length > 0 ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Mobile</th>
                <th>City</th>
                <th>Service</th>
                <th>Description</th>
                <th>Date received</th>
              </tr>
            </thead>
            <tbody>
              {leads.items.map((assignment) => {
                const enquiry = assignment.enquiry;
                return (
                  <tr key={assignment.id}>
                    <td>{enquiry.customer}</td>
                    <td className="nowrap">{enquiry.mobile}</td>
                    <td>{enquiry.city}</td>
                    <td>{enquiry.service.name}</td>
                    <td className="description-cell">{enquiry.description}</td>
                    <td className="nowrap">{formatDate(assignment.receivedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="pager">
        <button
          type="button"
          onClick={() => setLeadPage((page) => Math.max(1, page - 1))}
          disabled={leadPage <= 1 || leadsLoading}
        >
          Previous
        </button>
        <span>
          Page {leadPage} of {totalPages} · {total} lead{total === 1 ? '' : 's'}
          {leadsLoading ? ' · updating…' : ''}
        </span>
        <button
          type="button"
          onClick={() => setLeadPage((page) => Math.min(totalPages, page + 1))}
          disabled={leadPage >= totalPages || leadsLoading}
        >
          Next
        </button>
      </div>
    </article>
  );
}
