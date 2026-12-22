import Link from 'next/link';

export default function HomePage() {
  return (
    <div className="stack">
      <header className="page-header">
        <div>
          <p className="eyebrow">Full Stack Developer Assignment</p>
          <h1>Prowider lead distribution</h1>
          <p className="lede">
            Submit a customer enquiry, watch it get allocated to three eligible providers, and monitor live
            quotas and subscriptions.
          </p>
        </div>
      </header>

      <div className="grid-three">
        <Link href="/request-service" className="tile">
          <span className="tile-icon">01</span>
          <h2>Request service</h2>
          <p>Enquiry form for signed-in users with duplicate protection for the same mobile number and service.</p>
          <span className="tile-link">Open enquiry form →</span>
        </Link>
        <Link href="/dashboard" className="tile">
          <span className="tile-icon">02</span>
          <h2>Provider dashboard</h2>
          <p>
            All eight providers with services, monthly quota, total leads, remaining quota and a live lead
            list with search, filter and pagination.
          </p>
          <span className="tile-link">Open dashboard →</span>
        </Link>
        <Link href="/test-tools" className="tile">
          <span className="tile-icon">03</span>
          <h2>Test tools</h2>
          <p>
            Protected testing panel for simultaneous leads, payment simulations, duplicate callbacks and
            retries.
          </p>
          <span className="tile-link">Open test tools →</span>
        </Link>
      </div>

      <section className="card">
        <h2>What this system demonstrates</h2>
        <div className="grid-two">
          <ul className="check-list">
            <li>Three services and eight providers with persisted allocation rules</li>
            <li>Mandatory providers plus fair rotation through a persistent cursor</li>
            <li>Database-level duplicate protection and serializable allocation transactions</li>
            <li>Monthly quota of 10 leads per provider, with pending allocation reasons</li>
          </ul>
          <ul className="check-list">
            <li>Socket.IO dashboard updates delivered after database commit</li>
            <li>Razorpay TEST checkout verification with idempotent payment processing</li>
            <li>Protected payment simulations with signature validation and event history</li>
            <li>Notification failure tracking and safe retry without duplicate assignments</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
