'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, formatDate } from '@/lib/api';
import type {
  EnquiryListResponse,
  NotificationList,
  PaymentHistoryItem,
  ProviderListResponse,
  ProviderSummary,
} from '@/lib/types';

type EnquiryResult = {
  id: string;
  status: string;
  reason?: string | null;
  message: string;
};

type PaymentSimulationResponse = {
  success: boolean;
  rejected?: boolean;
  simulated?: boolean;
  duplicate?: boolean;
  outcome?: string;
  status?: string;
  paymentRecordId?: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  alreadyProcessed?: boolean;
  eventCount?: number;
  subscriptionStatus?: string;
  monthlyLimit?: number;
  used?: number;
  remaining?: number;
  providerUnchanged?: boolean;
  expectedCode?: string;
  validation?: { ok: false; status: number; error: string; code: string } | { ok: true };
  error?: string;
  code?: string;
};

type RetryPendingResponse = {
  processed: number;
  registered: number;
  pending: number;
  failed: number;
  skipped: number;
  failures: Array<{ id: string; reason: string }>;
};

type NotificationRetryResponse = {
  reset: number;
  configured: boolean;
  processed: number;
  sent: number;
  failed: number;
  skipped: number;
  message: string;
};

type LeadBatchResult = {
  index: number;
  customer: string;
  mobile: string;
  serviceId: number;
  status: string;
  detail: string;
  ok: boolean;
};

type PaymentAction = 'success' | 'failed' | 'duplicate' | 'invalid';

const ACTION_LABELS: Record<PaymentAction, string> = {
  success: 'Successful payment',
  failed: 'Failed payment',
  duplicate: 'Duplicate callback',
  invalid: 'Invalid signature',
};

function describePayment(action: PaymentAction, data: PaymentSimulationResponse) {
  if (action === 'invalid') {
    return {
      tone: data.rejected && data.providerUnchanged ? 'success' : 'error',
      headline:
        data.rejected && data.providerUnchanged
          ? `Invalid signature rejected (${data.expectedCode ?? 'INVALID_SIGNATURE'}). The provider was not changed.`
          : 'The invalid signature test did not produce the expected rejection.',
    };
  }
  if (action === 'duplicate') {
    const idempotent = data.outcome === 'DUPLICATE' || data.outcome === 'ALREADY_PROCESSED';
    return {
      tone: idempotent ? 'success' : 'error',
      headline: idempotent
        ? `Duplicate callback handled idempotently (outcome: ${data.outcome}). Quota was not reset again.`
        : `Duplicate callback returned an unexpected outcome: ${data.outcome ?? data.error ?? 'unknown'}.`,
    };
  }
  if (action === 'failed') {
    return {
      tone: data.status === 'FAILED' ? 'info' : 'error',
      headline:
        data.status === 'FAILED'
          ? `Failed payment recorded. Subscription stays ${data.subscriptionStatus ?? 'unchanged'} and quota was not reset.`
          : 'The failed payment simulation returned an unexpected result.',
    };
  }
  return {
    tone: data.success && data.status === 'SUCCESS' ? 'success' : 'error',
    headline:
      data.success && data.status === 'SUCCESS'
        ? `Payment processed. Subscription is ${data.subscriptionStatus}; quota ${data.used}/${data.monthlyLimit} used (${data.remaining} remaining).`
        : 'The successful payment simulation did not complete.',
  };
}

export function TestToolsPanel({ testKey, onLock }: { testKey: string; onLock: () => void }) {
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [pending, setPending] = useState<EnquiryListResponse | null>(null);
  const [pendingPage, setPendingPage] = useState(1);
  const [notifications, setNotifications] = useState<NotificationList | null>(null);
  const [payments, setPayments] = useState<PaymentHistoryItem[]>([]);
  const [selectedProvider, setSelectedProvider] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState('');

  const [leadResults, setLeadResults] = useState<LeadBatchResult[] | null>(null);
  const [leadSummary, setLeadSummary] = useState('');
  const usedMobilesRef = useRef<Set<string>>(new Set());

  const [paymentAction, setPaymentAction] = useState<PaymentAction | null>(null);
  const [paymentResponse, setPaymentResponse] = useState<PaymentSimulationResponse | null>(null);
  const [paymentError, setPaymentError] = useState('');

  const [retryPendingResult, setRetryPendingResult] = useState<RetryPendingResponse | null>(null);
  const [retryPendingError, setRetryPendingError] = useState('');
  const [retryNotificationResult, setRetryNotificationResult] = useState<NotificationRetryResponse | null>(null);
  const [retryNotificationError, setRetryNotificationError] = useState('');

  const [resetResult, setResetResult] = useState('');
  const [resetError, setResetError] = useState('');

  const handleError = useCallback(
    (err: unknown, setter: (message: string) => void) => {
      if (err instanceof ApiError && err.status === 401) {
        onLock();
        return;
      }
      setter(err instanceof Error ? err.message : 'The request failed.');
    },
    [onLock],
  );

  const loadProviders = useCallback(async () => {
    const data = await api<ProviderListResponse>('/api/providers?limit=100&sort=name', { testKey });
    setProviders(data.items);
    setSelectedProvider((current) => {
      if (current && data.items.some((provider) => String(provider.id) === current)) return current;
      return data.items[0] ? String(data.items[0].id) : '';
    });
  }, [testKey]);

  const loadPending = useCallback(async () => {
    const data = await api<EnquiryListResponse>(
      `/api/enquiries?status=Pending&sort=oldest&limit=10&page=${pendingPage}`,
      { testKey },
    );
    if (data.items.length === 0 && pendingPage > 1 && data.total > 0) {
      setPendingPage(Math.max(1, Math.ceil(data.total / 10)));
      return;
    }
    setPending(data);
  }, [pendingPage, testKey]);

  const loadNotifications = useCallback(async () => {
    setNotifications(await api<NotificationList>('/api/test-tools/notifications', { testKey }));
  }, [testKey]);

  const loadPayments = useCallback(async () => {
    const data = await api<{ items: PaymentHistoryItem[] }>('/api/test-tools/payments', { testKey });
    setPayments(data.items);
  }, [testKey]);

  const refreshAll = useCallback(async () => {
    setRefreshError('');
    try {
      await Promise.all([loadProviders(), loadPending(), loadNotifications(), loadPayments()]);
    } catch (err) {
      handleError(err, setRefreshError);
    }
  }, [handleError, loadNotifications, loadPayments, loadPending, loadProviders]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  function nextMobile() {
    let value: string;
    do {
      const random = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000_000;
      value = '9' + String(random).padStart(9, '0');
    } while (usedMobilesRef.current.has(value));
    usedMobilesRef.current.add(value);
    return value;
  }

  async function generateLeads(count: number) {
    if (busy) return;
    setBusy(`leads-${count}`);
    setLeadResults(null);
    setLeadSummary(`Submitting ${count} request${count === 1 ? '' : 's'} simultaneously…`);
    try {
      const names = ['Asha Sharma', 'Rohan Mehta', 'Neha Patel', 'Arjun Rao', 'Priya Singh'];
      const cities = ['Mumbai', 'Pune', 'Delhi', 'Bengaluru', 'Hyderabad'];
      const requests = Array.from({ length: count }, (_, index) => ({
        customer: `${names[index % names.length]} (Test)`,
        mobile: nextMobile(),
        city: cities[index % cities.length],
        serviceId: (index % 3) + 1,
        description: `Test enquiry for Service ${(index % 3) + 1} in ${cities[index % cities.length]}.`,
      }));
      const results = await Promise.allSettled(
        requests.map((request) =>
          api<EnquiryResult>('/api/enquiries', {
            method: 'POST',
            body: JSON.stringify(request),
          }),
        ),
      );
      const rows: LeadBatchResult[] = results.map((result, index) => {
        const request = requests[index];
        if (result.status === 'fulfilled') {
          return {
            index: index + 1,
            customer: request.customer,
            mobile: request.mobile,
            serviceId: request.serviceId,
            status: result.value.status,
            detail: `${result.value.id}${result.value.reason ? ` — ${result.value.reason}` : ''}`,
            ok: true,
          };
        }
        const reason = result.reason;
        return {
          index: index + 1,
          customer: request.customer,
          mobile: request.mobile,
          serviceId: request.serviceId,
          status: 'Error',
          detail: reason instanceof Error ? reason.message : String(reason),
          ok: false,
        };
      });
      setLeadResults(rows);
      const ok = rows.filter((row) => row.ok).length;
      const registered = rows.filter((row) => row.ok && row.status === 'Registered').length;
      setLeadSummary(
        `Total: ${count} · Successful requests: ${ok} · Failed: ${count - ok} · Registered: ${registered} · Pending: ${ok - registered}`,
      );
      await refreshAll();
    } catch (err) {
      setLeadSummary(err instanceof Error ? err.message : 'Unable to generate leads.');
    } finally {
      setBusy(null);
    }
  }

  async function runPaymentAction(action: PaymentAction) {
    if (busy || !selectedProvider) return;
    setBusy(`payment-${action}`);
    setPaymentAction(action);
    setPaymentResponse(null);
    setPaymentError('');
    try {
      const providerId = `provider_${selectedProvider}`;
      const data =
        action === 'duplicate'
          ? await api<PaymentSimulationResponse>('/api/test-tools/payments/duplicate', {
              method: 'POST',
              testKey,
              body: JSON.stringify({ providerId }),
            })
          : await api<PaymentSimulationResponse>('/api/test-tools/payments/simulate', {
              method: 'POST',
              testKey,
              body: JSON.stringify({
                providerId,
                outcome: action === 'invalid' ? 'invalid-signature' : action,
              }),
            });
      setPaymentResponse(data);
      await refreshAll();
    } catch (err) {
      handleError(err, setPaymentError);
    } finally {
      setBusy(null);
    }
  }

  async function retryPending() {
    if (busy) return;
    setBusy('retry-pending');
    setRetryPendingError('');
    setRetryPendingResult(null);
    try {
      const result = await api<RetryPendingResponse>('/api/test-tools/retry-pending', {
        method: 'POST',
        testKey,
      });
      setRetryPendingResult(result);
      await refreshAll();
    } catch (err) {
      handleError(err, setRetryPendingError);
    } finally {
      setBusy(null);
    }
  }

  async function retryNotifications() {
    if (busy) return;
    setBusy('retry-notifications');
    setRetryNotificationError('');
    setRetryNotificationResult(null);
    try {
      const result = await api<NotificationRetryResponse>('/api/test-tools/notifications/retry', {
        method: 'POST',
        testKey,
      });
      setRetryNotificationResult(result);
      await refreshAll();
    } catch (err) {
      handleError(err, setRetryNotificationError);
    } finally {
      setBusy(null);
    }
  }

  async function resetQuota() {
    if (busy || !selectedProvider) return;
    if (!window.confirm('Reset this provider’s monthly quota usage to zero?')) return;
    setBusy('reset-quota');
    setResetError('');
    setResetResult('');
    try {
      const result = await api<{ success: boolean; providerId: number; remainingQuota: number }>(
        `/api/test-tools/providers/${selectedProvider}/reset-quota`,
        { method: 'POST', testKey },
      );
      setResetResult(
        `Quota reset for provider ${result.providerId}. Remaining quota is now ${result.remainingQuota}.`,
      );
      await refreshAll();
    } catch (err) {
      handleError(err, setResetError);
    } finally {
      setBusy(null);
    }
  }

  const paymentDescription = paymentAction && paymentResponse
    ? describePayment(paymentAction, paymentResponse)
    : null;
  const pendingTotalPages = pending ? Math.max(1, Math.ceil(pending.total / 10)) : 1;

  return (
    <div className="stack">
      <div className="panel-toolbar">
        <button type="button" onClick={() => void refreshAll()} disabled={busy !== null}>
          Refresh all data
        </button>
        <button type="button" onClick={onLock}>
          Lock test tools
        </button>
      </div>
      {refreshError ? (
        <p className="status-message error" role="alert">
          {refreshError}
        </p>
      ) : null}

      <section className="card">
        <div className="section-head">
          <div>
            <h2>1 · Generate test leads</h2>
            <p className="muted small">
              Submits real requests to <code>POST /api/enquiries</code> simultaneously to exercise allocation,
              quotas and duplicate protection.
            </p>
          </div>
        </div>
        <div className="button-row">
          <button
            type="button"
            className="primary"
            onClick={() => void generateLeads(1)}
            disabled={busy !== null}
          >
            {busy === 'leads-1' ? 'Generating…' : 'Generate one lead'}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => void generateLeads(10)}
            disabled={busy !== null}
          >
            {busy === 'leads-10' ? 'Generating…' : 'Generate 10 leads simultaneously'}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => void generateLeads(20)}
            disabled={busy !== null}
          >
            {busy === 'leads-20' ? 'Generating…' : 'Generate 20 leads simultaneously'}
          </button>
        </div>
        {leadSummary ? (
          <p className="status-message info" role="status" aria-live="polite">
            {leadSummary}
          </p>
        ) : null}
        {leadResults && leadResults.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Customer</th>
                  <th>Mobile</th>
                  <th>Service</th>
                  <th>Result</th>
                  <th>Enquiry / reason</th>
                </tr>
              </thead>
              <tbody>
                {leadResults.map((row) => (
                  <tr key={row.index}>
                    <td>{row.index}</td>
                    <td>{row.customer}</td>
                    <td className="nowrap">{row.mobile}</td>
                    <td>Service {row.serviceId}</td>
                    <td>
                      <span className={row.ok && row.status === 'Registered' ? 'badge good' : row.ok ? 'badge pending' : 'badge bad'}>
                        {row.status}
                      </span>
                    </td>
                    <td className="id-cell">{row.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="section-head">
          <div>
            <h2>2 · Payment simulation</h2>
            <p className="muted small">
              Exercises the same HMAC signature check and idempotent payment result handler as Razorpay
              verification, without a public webhook endpoint.
            </p>
          </div>
          <label className="provider-picker">
            Provider
            <select
              value={selectedProvider}
              onChange={(event) => setSelectedProvider(event.target.value)}
              disabled={busy !== null}
            >
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name} — {provider.subscriptionStatus ?? 'Unknown'} ({provider.used}/
                  {provider.monthlyLimit})
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="button-row">
          <button
            type="button"
            className="primary"
            onClick={() => void runPaymentAction('success')}
            disabled={busy !== null || !selectedProvider}
          >
            {busy === 'payment-success' ? 'Simulating…' : 'Simulate successful payment'}
          </button>
          <button
            type="button"
            onClick={() => void runPaymentAction('failed')}
            disabled={busy !== null || !selectedProvider}
          >
            {busy === 'payment-failed' ? 'Simulating…' : 'Simulate failed payment'}
          </button>
          <button
            type="button"
            onClick={() => void runPaymentAction('duplicate')}
            disabled={busy !== null || !selectedProvider}
          >
            {busy === 'payment-duplicate' ? 'Replaying…' : 'Trigger duplicate callback'}
          </button>
          <button
            type="button"
            onClick={() => void runPaymentAction('invalid')}
            disabled={busy !== null || !selectedProvider}
          >
            {busy === 'payment-invalid' ? 'Testing…' : 'Test invalid signature'}
          </button>
        </div>

        {paymentError ? (
          <p className="status-message error" role="alert">
            {paymentError}
          </p>
        ) : null}

        {paymentDescription && paymentResponse ? (
          <div className={`status-message ${paymentDescription.tone}`} role="status" aria-live="polite">
            <strong>
              {ACTION_LABELS[paymentAction as PaymentAction]}: {paymentDescription.headline}
            </strong>
            <div className="kv-grid">
              {paymentResponse.outcome ? (
                <div>
                  <span>Outcome</span>
                  <strong>{paymentResponse.outcome}</strong>
                </div>
              ) : null}
              {paymentResponse.status ? (
                <div>
                  <span>Payment status</span>
                  <strong>{paymentResponse.status}</strong>
                </div>
              ) : null}
              {paymentResponse.subscriptionStatus ? (
                <div>
                  <span>Subscription</span>
                  <strong>{paymentResponse.subscriptionStatus}</strong>
                </div>
              ) : null}
              {typeof paymentResponse.used === 'number' && typeof paymentResponse.monthlyLimit === 'number' ? (
                <div>
                  <span>Quota used</span>
                  <strong>
                    {paymentResponse.used}/{paymentResponse.monthlyLimit} ({paymentResponse.remaining} remaining)
                  </strong>
                </div>
              ) : null}
              {typeof paymentResponse.eventCount === 'number' ? (
                <div>
                  <span>Event history entries</span>
                  <strong>{paymentResponse.eventCount}</strong>
                </div>
              ) : null}
              {typeof paymentResponse.alreadyProcessed === 'boolean' ? (
                <div>
                  <span>Already processed</span>
                  <strong>{paymentResponse.alreadyProcessed ? 'Yes' : 'No'}</strong>
                </div>
              ) : null}
              {typeof paymentResponse.providerUnchanged === 'boolean' ? (
                <div>
                  <span>Provider unchanged</span>
                  <strong>{paymentResponse.providerUnchanged ? 'Yes' : 'No'}</strong>
                </div>
              ) : null}
              {paymentResponse.razorpayPaymentId ? (
                <div>
                  <span>Payment reference</span>
                  <strong className="id-cell">{paymentResponse.razorpayPaymentId}</strong>
                </div>
              ) : null}
            </div>
            <details>
              <summary>Raw response</summary>
              <pre>{JSON.stringify(paymentResponse, null, 2)}</pre>
            </details>
          </div>
        ) : null}

        <h3>Payment event history</h3>
        {payments.length === 0 ? (
          <p className="empty">No payment records yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Order / payment IDs</th>
                  <th>Events</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id}>
                    <td>
                      {payment.providerName}
                      <div className="muted small">{payment.id}</div>
                    </td>
                    <td className="nowrap">
                      {(payment.amount / 100).toFixed(2)} {payment.currency}
                    </td>
                    <td>
                      <span
                        className={
                          payment.status === 'SUCCESS'
                            ? 'badge good'
                            : payment.status === 'FAILED'
                              ? 'badge bad'
                              : 'badge pending'
                        }
                      >
                        {payment.status}
                      </span>
                    </td>
                    <td className="id-cell">
                      <div>{payment.razorpayOrderId ?? '—'}</div>
                      <div>{payment.razorpayPaymentId ?? '—'}</div>
                    </td>
                    <td className="events-cell">
                      {payment.events.length === 0
                        ? 'No events'
                        : payment.events.map((event) => (
                            <div key={event.id}>
                              <span className="badge neutral">{event.status}</span> {event.id}{' '}
                              <span className="muted small">{formatDate(event.createdAt)}</span>
                            </div>
                          ))}
                    </td>
                    <td className="nowrap">{formatDate(payment.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="section-head">
          <div>
            <h2>3 · Provider quotas</h2>
            <p className="muted small">Current-month usage and remaining quota for every provider.</p>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Provider</th>
                <th>Status</th>
                <th>Subscription</th>
                <th>Services</th>
                <th>Monthly quota</th>
                <th>Used</th>
                <th>Remaining</th>
                <th>Total leads</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.id}>
                  <td>{provider.name}</td>
                  <td>
                    <span className={provider.active ? 'badge good' : 'badge bad'}>
                      {provider.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td>
                    <span className={provider.subscriptionStatus === 'ACTIVE' ? 'badge good' : 'badge neutral'}>
                      {provider.subscriptionStatus ?? 'Unknown'}
                    </span>
                  </td>
                  <td>{provider.services.map((service) => service.name).join(', ')}</td>
                  <td>{provider.monthlyLimit}</td>
                  <td>{provider.used}</td>
                  <td>{provider.remaining}</td>
                  <td>{provider.totalLeadsReceived}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="section-head">
          <div>
            <h2>4 · Pending lead allocations</h2>
            <p className="muted small">
              Leads waiting for mandatory or rotation providers to become available. The reason is stored on
              each enquiry.
            </p>
          </div>
          <button type="button" onClick={() => void refreshAll()} disabled={busy !== null}>
            Refresh
          </button>
        </div>
        {pending && pending.items.length === 0 ? (
          <p className="empty">No pending enquiries.</p>
        ) : null}
        {pending && pending.items.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Customer</th>
                  <th>Mobile</th>
                  <th>City</th>
                  <th>Service</th>
                  <th>Created</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {pending.items.map((enquiry) => (
                  <tr key={enquiry.id}>
                    <td className="id-cell">{enquiry.id}</td>
                    <td>{enquiry.customer}</td>
                    <td className="nowrap">{enquiry.mobile}</td>
                    <td>{enquiry.city}</td>
                    <td>{enquiry.service.name}</td>
                    <td className="nowrap">{formatDate(enquiry.createdAt)}</td>
                    <td>{enquiry.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="pager">
          <button
            type="button"
            onClick={() => setPendingPage((page) => Math.max(1, page - 1))}
            disabled={pendingPage <= 1}
          >
            Previous
          </button>
          <span>
            Page {pendingPage} of {pendingTotalPages} · {pending?.total ?? 0} pending
          </span>
          <button
            type="button"
            onClick={() => setPendingPage((page) => Math.min(pendingTotalPages, page + 1))}
            disabled={pendingPage >= pendingTotalPages}
          >
            Next
          </button>
        </div>
      </section>

      <section className="card">
        <div className="section-head">
          <div>
            <h2>5 · Retry failed allocations and notifications</h2>
            <p className="muted small">
              Retrying notifications only requeues delivery records; it never creates duplicate assignments.
            </p>
          </div>
        </div>

        <div className="retry-block">
          <h3>Pending allocations</h3>
          <button type="button" onClick={() => void retryPending()} disabled={busy !== null}>
            {busy === 'retry-pending' ? 'Retrying…' : 'Retry pending allocations'}
          </button>
          {retryPendingError ? (
            <p className="status-message error" role="alert">
              {retryPendingError}
            </p>
          ) : null}
          {retryPendingResult ? (
            <div className="status-message info" role="status" aria-live="polite">
              <strong>
                Processed: {retryPendingResult.processed} · Registered: {retryPendingResult.registered} · Still
                pending: {retryPendingResult.pending} · Errors: {retryPendingResult.failed} · Skipped:{' '}
                {retryPendingResult.skipped}
              </strong>
              {retryPendingResult.failures.length > 0 ? (
                <ul className="plain-list">
                  {retryPendingResult.failures.map((failure) => (
                    <li key={failure.id}>
                      {failure.id}: {failure.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="retry-block">
          <h3>Notifications</h3>
          <div className="button-row">
            <button type="button" onClick={() => void retryNotifications()} disabled={busy !== null}>
              {busy === 'retry-notifications' ? 'Retrying…' : 'Retry failed notifications'}
            </button>
            {notifications
              ? Object.entries(notifications.counts).map(([status, count]) => (
                  <span key={status} className="badge neutral">
                    {status}: {count}
                  </span>
                ))
              : null}
          </div>
          {retryNotificationError ? (
            <p className="status-message error" role="alert">
              {retryNotificationError}
            </p>
          ) : null}
          {retryNotificationResult ? (
            <p className="status-message info" role="status" aria-live="polite">
              {retryNotificationResult.message}
            </p>
          ) : null}
          {notifications && notifications.items.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Attempts</th>
                    <th>Provider</th>
                    <th>Lead</th>
                    <th>Last error</th>
                    <th>Received</th>
                  </tr>
                </thead>
                <tbody>
                  {notifications.items.slice(0, 15).map((item) => (
                    <tr key={item.id}>
                      <td>
                        <span
                          className={
                            item.status === 'SENT'
                              ? 'badge good'
                              : item.status === 'FAILED'
                                ? 'badge bad'
                                : 'badge pending'
                          }
                        >
                          {item.status}
                        </span>
                      </td>
                      <td>{item.attempts}</td>
                      <td>{item.providerName}</td>
                      <td>
                        {item.customer}
                        <div className="muted small">
                          {item.mobile} · {item.city} · {item.service}
                        </div>
                      </td>
                      <td>{item.lastError ?? '—'}</td>
                      <td className="nowrap">{formatDate(item.receivedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">No notification records yet.</p>
          )}
        </div>
      </section>

      <section className="card">
        <div className="section-head">
          <div>
            <h2>6 · Reset provider quota</h2>
            <p className="muted small">
              Testing helper for the selected provider. It does not change existing assignments or total leads
              received.
            </p>
          </div>
        </div>
        <div className="button-row">
          <button type="button" onClick={() => void resetQuota()} disabled={busy !== null || !selectedProvider}>
            {busy === 'reset-quota' ? 'Resetting…' : 'Reset selected provider’s monthly quota'}
          </button>
        </div>
        {resetResult ? (
          <p className="status-message success" role="status" aria-live="polite">
            {resetResult}
          </p>
        ) : null}
        {resetError ? (
          <p className="status-message error" role="alert">
            {resetError}
          </p>
        ) : null}
      </section>
    </div>
  );
}
