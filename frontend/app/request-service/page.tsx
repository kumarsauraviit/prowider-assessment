'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';
import type { ProviderListResponse, Service } from '@/lib/types';

type EnquiryResult = {
  id: string;
  status: string;
  reason?: string | null;
  message: string;
};

const initialForm = {
  customer: '',
  mobile: '',
  city: '',
  serviceId: '',
  description: '',
};

export default function RequestServicePage() {
  const [services, setServices] = useState<Service[]>([]);
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<EnquiryResult | null>(null);

  useEffect(() => {
    let active = true;
    api<ProviderListResponse>('/api/providers?limit=100')
      .then((data) => {
        if (!active) return;
        const unique = new Map<number, Service>();
        for (const provider of data.items) {
          for (const service of provider.services) unique.set(service.id, service);
        }
        setServices(Array.from(unique.values()).sort((a, b) => a.id - b.id));
      })
      .catch(() => {
        if (active) setServices([]);
      });
    return () => {
      active = false;
    };
  }, []);

  function updateField(field: keyof typeof initialForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setResult(null);

    const normalizedMobile = form.mobile.replace(/[\s()-]/g, '');
    if (!form.customer.trim()) return setError('Please enter the customer name.');
    if (!/^\+?\d{10,15}$/.test(normalizedMobile)) {
      return setError('Please enter a valid mobile number (10 to 15 digits).');
    }
    if (!form.city.trim()) return setError('Please enter the city.');
    if (!form.serviceId) return setError('Please select a service type.');
    if (!form.description.trim()) return setError('Please describe the requirement.');

    setSubmitting(true);
    try {
      const response = await api<EnquiryResult>('/api/enquiries', {
        method: 'POST',
        body: JSON.stringify({
          customer: form.customer.trim(),
          mobile: form.mobile.trim(),
          city: form.city.trim(),
          serviceId: Number(form.serviceId),
          description: form.description.trim(),
        }),
      });
      setResult(response);
      setForm(initialForm);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError('This mobile number has already submitted an enquiry for this service.');
      } else {
        setError(err instanceof Error ? err.message : 'Unable to submit the enquiry.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="stack narrow">
      <header className="page-header">
        <div>
          <p className="eyebrow">Feature 1 · Customer enquiry form</p>
          <h1>Request a service</h1>
          <p className="lede">
            Submit an enquiry and Prowider automatically distributes it to three eligible providers. The same
            mobile number can request different services, but not the same service twice.
          </p>
        </div>
      </header>

      <section className="card">
        <form className="form-grid" onSubmit={handleSubmit} noValidate>
          <label>
            Customer name
            <input
              type="text"
              value={form.customer}
              maxLength={120}
              onChange={(event) => updateField('customer', event.target.value)}
              placeholder="e.g. Asha Sharma"
              required
            />
          </label>

          <label>
            Mobile number
            <input
              type="tel"
              value={form.mobile}
              maxLength={20}
              onChange={(event) => updateField('mobile', event.target.value)}
              placeholder="e.g. 9999999999"
              required
            />
          </label>

          <label>
            City
            <input
              type="text"
              value={form.city}
              maxLength={120}
              onChange={(event) => updateField('city', event.target.value)}
              placeholder="e.g. Mumbai"
              required
            />
          </label>

          <label>
            Service type
            <select
              value={form.serviceId}
              onChange={(event) => updateField('serviceId', event.target.value)}
              required
            >
              <option value="">Select a service</option>
              {services.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name}
                </option>
              ))}
            </select>
          </label>

          <label className="full">
            Description of requirement
            <textarea
              value={form.description}
              maxLength={4000}
              rows={4}
              onChange={(event) => updateField('description', event.target.value)}
              placeholder="Describe what the customer needs"
              required
            />
          </label>

          <div className="form-actions full">
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? 'Submitting…' : 'Submit enquiry'}
            </button>
            <span className="hint">All fields are validated on the client and again on the server.</span>
          </div>
        </form>

        {error ? (
          <p className="status-message error" role="alert">
            {error}
          </p>
        ) : null}

        {result ? (
          <div className="status-message success" role="status" aria-live="polite">
            <strong>{result.message}</strong>
            <div className="result-lines">
              <span>Enquiry ID: {result.id}</span>
              <span>Status: {result.status}</span>
              {result.reason ? <span>Reason: {result.reason}</span> : null}
            </div>
            <Link href="/dashboard">View on the live dashboard →</Link>
          </div>
        ) : null}
      </section>

      <section className="card">
        <h2>How distribution works</h2>
        <div className="grid-two">
          <ul className="check-list">
            <li>
              <strong>Service 1:</strong> Provider 1 is mandatory, plus two from Providers 2, 3 and 4.
            </li>
            <li>
              <strong>Service 2:</strong> Provider 5 is mandatory, plus two from Providers 6, 7 and 8.
            </li>
            <li>
              <strong>Service 3:</strong> Providers 1 and 4 are mandatory, plus one from Providers 2, 3, 5, 6,
              7 and 8.
            </li>
          </ul>
          <ul className="check-list">
            <li>Remaining providers are picked through a persistent, fair rotation.</li>
            <li>Inactive providers and providers at their monthly quota of 10 are skipped.</li>
            <li>
              If a mandatory provider is unavailable, the lead is saved as <em>Pending allocation</em> with a
              reason instead of breaking the rules.
            </li>
            <li>Pending leads are retried automatically and can also be retried from Test tools.</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
