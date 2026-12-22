# Prowider – Lead Generation & Automatic Distribution System

A full-stack implementation of the Prowider internship assignment. Customers submit service enquiries,
the backend automatically distributes each lead to exactly three eligible providers using persisted
allocation rules and monthly quotas, and provider dashboards update in real time. Subscriptions use
Razorpay TEST Checkout verification or protected payment simulations, and a protected test panel exercises
lead generation, payments, retries and quotas. Basic email/password accounts are stored in PostgreSQL with
database-backed sessions, and account and provider emails are delivered by a BullMQ background worker
using Redis and the configured SMTP account.

## Live deployment

| | URL |
| --- | --- |
| **Frontend demo** | <https://prowider-frontend.vercel.app> |
| **Backend API / Socket.IO** | <https://prowider-backend-production.up.railway.app> |
| **GitHub repository** | <https://github.com/kumarsauraviit/prowider-assessment> |

The public demo runs on free-tier managed services: Next.js on **Vercel**, the API + Socket.IO +
in-process workers in a Docker container on **Railway**, PostgreSQL on **Neon**, and Redis on **Railway**
for BullMQ email jobs. Because Railway's free plan blocks outbound SMTP, the BullMQ worker delivers mail
through the protected `/api/email-relay` route on Vercel, which sends over the configured SMTP account
(Vercel allows ports 465/587). Deployment steps are in
[`DEPLOYMENT.md`](DEPLOYMENT.md#option-a--free-tier-managed-deployment-vercel--railway--neon).

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, custom responsive CSS, Socket.IO client |
| Backend | Node.js 24, TypeScript, built-in HTTP server, `tsx` runtime |
| Database | PostgreSQL 17 with Prisma ORM and SQL migrations |
| Authentication | Email/password accounts, `scrypt` password hashes, PostgreSQL-backed sessions, HttpOnly cookie |
| Queue / email | Redis + BullMQ email worker, Nodemailer SMTP (direct or through the Vercel HTTPS relay when SMTP egress is blocked) |
| Real-time | Socket.IO over WebSocket, backed by PostgreSQL `LISTEN` / `NOTIFY` |
| Payments | Razorpay TEST Standard Checkout (server-side order + signature verification) |
| Notifications | Persisted notification/email logs with BullMQ retries |
| Deployment | Vercel (frontend) + Railway (backend) + Neon (PostgreSQL) free tier; Dockerfiles, `docker-compose.yml` and `docker-compose.prod.yml` for local/VPS use |

## Features

- **Customer enquiry form (`/request-service`)** – customer name, mobile number, city, service type and
  description with client + server validation.
- **Duplicate enquiry rule** – the same mobile number cannot submit the same service twice; the database
  primary key `(mobile, serviceId)` enforces this even under simultaneous requests, and concurrent
  duplicates return HTTP 409. The same mobile can request a different service.
- **Automatic lead distribution** – every lead is allocated to exactly three eligible providers according
  to persisted rules, with fair rotation, active-provider checks and a monthly quota of 10.
- **Provider dashboard (`/dashboard`)** – all eight providers with services, monthly quota, total leads
  received, used/remaining quota, and a lead list showing customer, mobile, city, service, description and
  date received. Each provider section supports lead search, service filtering and pagination.
- **Real-time updates** - Socket.IO pushes committed allocation, pending and provider-update events to the
  dashboard without a browser refresh, including quota counters and lead rows.
- **Basic authentication (`/register`, `/login`, `/account`)** - email/password accounts stored in the
  PostgreSQL `User` table. Passwords are hashed with `scrypt`; login creates a random session token stored
  as a SHA-256 hash in `Session` and sent to the browser as an `HttpOnly`, `SameSite=Lax` cookie. **All
  service pages and APIs require a signed-in account:** unauthenticated page requests are redirected to
  `/login` by `frontend/proxy.ts`, every backend API except register/login/logout/me returns `401`, and
  Socket.IO requires a short-lived HMAC realtime token obtained from `/api/realtime-token`. The `/account`
  page shows the signed-in profile and email history.
- **BullMQ email service** - registration writes a welcome `EmailLog` row and enqueues it in Redis via
  BullMQ; submitting an enquiry queues an `enquiry-received` confirmation to the submitting user's
  **registered account email**; `/account` can queue a test email and list delivery history/status. A
  BullMQ worker (started by the notification worker or inside the API when `RUN_WORKERS=true`) delivers
  jobs with retries and exponential backoff, then updates `EmailLog` / `Notification` rows. Failed account
  emails can be retried from `/account`.
- **Registered-email provider notifications** - each account can be linked to one provider (Provider 1–8)
  from `/account`. Provider lead emails are sent to the registered email of the user linked to that
  provider; `PROVIDER_EMAILS` is only an optional static fallback. Each provider can be linked to one
  account, so different registered users can receive different providers' leads.
- **Subscription and payment confirmation** – pending payment creation, Razorpay TEST Checkout order,
  HMAC signature validation, captured-payment verification, idempotent activation, quota reset to 10,
  failed-payment handling and payment event history.
- **Protected test tools (`/test-tools`)** – simulate successful/failed payments, duplicate callbacks and
  invalid signatures; generate 1/10/20 simultaneous leads; view quotas, pending allocations, payment
  history and notifications; retry failed allocations and notifications; reset a provider's monthly quota.
- **Concurrency reliability** – serializable transactions, row locks, unique constraints, atomic quota
  increments and retry of serialization failures; tested with 20 simultaneous submissions.
- **Error recovery** – notification failures are persisted with attempts and error messages; retrying
  requeues failed jobs without touching assignments or quotas. Pending allocations can be retried by a
  worker or from the test panel.
- **Real-time dashboard updates and rule persistence** across restarts are backed by PostgreSQL.

## Repository structure

```text
.
├─ backend/
│  ├─ prisma/
│  │  ├─ schema.prisma          # Database models
│  │  ├─ seed.ts                # 3 services, 8 providers, allocation rules
│  │  └─ migrations/            # SQL migrations (applied with prisma migrate deploy)
│  ├─ src/
│  │  ├─ index.ts               # HTTP API + Socket.IO server
│  │  ├─ realtime.ts            # PostgreSQL LISTEN/NOTIFY -> Socket.IO rooms
│  │  ├─ services/
│  │  │  ├─ allocation.ts       # Serializable allocation transaction + rotation
│  │  │  ├─ dashboard.ts        # Provider/enquiry/dashboard read queries
│  │  │  ├─ subscriptions.ts    # POST /api/subscribe pending payment
│  │  │  ├─ razorpay-orders.ts  # Server-side Razorpay order creation
│  │  │  ├─ payment-verification.ts  # Checkout HMAC + Razorpay captured check
│  │  │  ├─ payment-results.ts  # Idempotent transactional payment state transition
│  │  │  ├─ payment-simulation.ts    # Protected signature simulation + payment history
│  │  │  ├─ auth.ts             # Password hashing, sessions, cookie helpers
│  │  │  ├─ email-config.ts     # SMTP config + direct/relay delivery helper
│  │  │  ├─ provider-email.ts   # Provider recipient resolution + lead email content
│  │  │  ├─ email-queue.ts      # BullMQ queue/worker, EmailLog history, retries
│  │  │  ├─ notifications.ts    # Provider notification queue + polling fallback
│  │  │  ├─ provider-quota.ts   # Shared provider quota snapshot for payments
│  │  │  └─ retry-pending.ts    # Retry pending allocations
│  │  ├─ workers/
│  │  │  ├─ allocation.ts       # Periodic pending-allocation retry
│  │  │  ├─ notifications.ts    # Starts notification poller + BullMQ email worker
│  │  │  └─ loops.ts            # Shared worker loops for standalone/API worker mode
│  │  └─ db.ts
│  ├─ tests/                    # Isolated integration tests + runner
│  ├─ Dockerfile
│  ├─ compose.yaml              # Optional local PostgreSQL container
│  └─ .env.example
├─ frontend/
│  ├─ app/
│  │  ├─ dashboard/page.tsx     # /dashboard provider dashboard
│  │  ├─ request-service/page.tsx
│  │  ├─ test-tools/page.tsx    # Key-gated test panel
│  │  ├─ login/page.tsx, register/page.tsx, account/page.tsx
│  │  ├─ api/[...path]/route.ts # Runtime proxy to the backend API (forwards cookies)
│  │  ├─ api/email-relay/route.ts # Protected SMTP relay for the BullMQ worker
│  │  ├─ config/route.ts        # Runtime Socket.IO URL for the browser
│  │  ├─ page.tsx, layout.tsx, globals.css
│  ├─ proxy.ts                  # Redirects visitors without a session cookie to /login
│  ├─ components/               # ProviderSection, TestToolsPanel, Nav
│  ├─ lib/                      # API client, types, Razorpay checkout, realtime client
│  ├─ Dockerfile
│  ├─ .env.example
│  └─ package.json
├─ deploy/
│  ├─ Caddyfile                 # HTTPS reverse proxy for frontend + Socket.IO
│  └─ env.production.example    # Production environment template
├─ docker-compose.yml           # Local full stack: Postgres + API + workers + Next.js
├─ docker-compose.prod.yml      # Production stack with Caddy + automatic HTTPS
├─ render.yaml                  # Optional Render Blueprint (Railway is used for the live demo)
├─ DEPLOYMENT.md                # Free-tier (Vercel + Railway + Neon) and VPS deployment, smoke tests
└─ README.md
```

## Local setup

### Prerequisites

- Node.js 24+ and npm
- PostgreSQL 17 (local installation, a hosted database, or Docker)
- Redis 7+ for BullMQ email jobs (for example `docker run -d --name prowider-redis -p 6379:6379 redis:7-alpine`)

### 1. Database

Start PostgreSQL, for example with the included local container:

```powershell
docker compose -f backend/compose.yaml up -d
```

This creates database `prowider` with user `postgres` / password `password` on port `5432`. Then use:

```env
DATABASE_URL="postgresql://postgres:password@localhost:5432/prowider?schema=public"
```

(If you already have PostgreSQL running on another port, point `DATABASE_URL` at it instead.)

### 2. Backend

From the repository root:

```powershell
npm.cmd --prefix backend install
Copy-Item backend/.env.example backend/.env   # then edit the values
npm.cmd run db:generate
npm.cmd run db:deploy
npm.cmd run db:seed
npm.cmd --prefix backend run typecheck
```

`db:deploy` applies all migrations and `db:seed` idempotently creates the initial data:
Services 1–3, Providers 1–8 (Providers 1–4 offer Services 1 & 3; Providers 5–8 offer Services 2 & 3),
a monthly quota of 10 per provider, and the three persisted allocation rules.

Start the API and workers in separate terminals (from the repository root):

```powershell
npm.cmd --prefix backend run dev                 # API + Socket.IO on http://127.0.0.1:5000
npm.cmd --prefix backend run worker:allocation   # retries Pending enquiries every minute
npm.cmd --prefix backend run worker:notifications # sends/retries notification jobs every minute
```

### 3. Next.js frontend

```powershell
npm.cmd --prefix frontend install
npm.cmd --prefix frontend run dev
```

Open:

- Dashboard: <http://localhost:3000/dashboard>
- Customer enquiry form: <http://localhost:3000/request-service>
- Protected test tools: <http://localhost:3000/test-tools>
- Sign in / create account: <http://localhost:3000/login> and <http://localhost:3000/register>
- Account and email history: <http://localhost:3000/account>
- Landing page: <http://localhost:3000>

The Next.js server proxies `/api/*` to `BACKEND_URL` (default `http://127.0.0.1:5000`) and exposes
`/config` with `SOCKET_URL` (default `http://127.0.0.1:5000`) for the browser's Socket.IO connection.

### Environment variables

**`backend/.env`**

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | For live Checkout | Razorpay TEST mode keys. Only the key ID is sent to the browser |
| `TEST_TOOLS_KEY` | Yes for test tools | Shared key required in the `x-test-tools-key` header on every `/api/test-tools/*` request; also unlocks `/test-tools` in the UI |
| `TEST_PAYMENT_SECRET` | Yes for payment simulation | Shared HMAC secret used by simulated payment callbacks |
| `REDIS_URL` | Yes for BullMQ | Redis connection used by the email queue and worker, e.g. `redis://127.0.0.1:6379`. Without it, user emails stay `PENDING` and provider notifications use the direct polling fallback |
| `SMTP_USER`, `SMTP_PASS` | Yes for email | SMTP account used by welcome/test emails and provider notifications. For Gmail use a 16-character App Password |
| `SMTP_HOST`, `SMTP_PORT`, `NOTIFICATION_FROM` | Optional | Defaults: `smtp.gmail.com`, `587`, `SMTP_USER` |
| `PROVIDER_EMAILS` | Optional | Static fallback JSON providerId → email mapping (e.g. `{"1":"provider1@example.com"}`). Priority: linked provider user on `/account` → this mapping → registered email of the user who submitted the enquiry |
| `EMAIL_RELAY_URL`, `EMAIL_RELAY_KEY` | Optional | When both are set, the BullMQ worker posts mail to this HTTPS relay instead of opening SMTP connections (used on Railway Free, where outbound SMTP is blocked) |
| `APP_URL` | Optional | Public frontend origin used in account email links, e.g. `https://prowider-frontend.vercel.app` |
| `SESSION_TTL_DAYS` | Optional | Login session lifetime in days (default `7`, maximum `90`) |
| `AUTH_SECRET` | Recommended | Long random secret used to sign Socket.IO realtime tokens (falls back to `TEST_PAYMENT_SECRET` locally). Set a distinct value in production |
| `HOST`, `PORT` | Optional | API bind host/port. Defaults: `127.0.0.1`, `5000` |
| `RUN_WORKERS` | Optional | Set to `true` to run the allocation loop, notification poller and BullMQ email worker inside the API process (used by the Railway single-service deployment); keep unset/false when running separate workers |

**`frontend/.env` (or process environment)**

| Variable | Default | Purpose |
| --- | --- | --- |
| `BACKEND_URL` | `http://127.0.0.1:5000` | Backend URL used by the Next.js server-side API proxy |
| `SOCKET_URL` | `http://127.0.0.1:5000` | Socket.IO URL returned to the browser |
| `SMTP_USER`, `SMTP_PASS`, `SMTP_HOST`, `SMTP_PORT`, `NOTIFICATION_FROM` | — | Only needed for the `/api/email-relay` route in production (Vercel), where the BullMQ worker on Railway cannot reach SMTP ports |
| `EMAIL_RELAY_KEY` | — | Shared secret required in the `x-email-relay-key` header on `/api/email-relay`; must match the backend's `EMAIL_RELAY_KEY` |

The workspace's local `backend/.env` uses `TEST_TOOLS_KEY=prowider-local-test-tools-key`; change all
test keys before deployment. Docker Compose defaults to `change_me_test_tools_key` when
`TEST_TOOLS_KEY` is not supplied in the shell.

### Test tools key troubleshooting

`/test-tools` validates the key by calling `GET /api/test-tools/notifications` with the
`x-test-tools-key` header. The key must match the backend process's `TEST_TOOLS_KEY` exactly
(case-sensitive, without the `TEST_TOOLS_KEY=` prefix).

- **Local development:** enter `prowider-local-test-tools-key` (the value in `backend/.env`).
- **Docker Compose without an override:** enter `change_me_test_tools_key`.
- **`401` / “Invalid test tools key”:** the submitted value does not match the backend's
  `TEST_TOOLS_KEY`, or the backend was restarted with a different environment. Click **Lock test tools**
  or clear the `prowider-test-tools-key` `sessionStorage` entry, then retry.
- **`503` / “Test tools are disabled”:** `TEST_TOOLS_KEY` is not set on the backend. Start the backend from
  the `backend/` directory so it loads `backend/.env`, or pass the variable explicitly.
- The test tools key is unrelated to the Razorpay key ID/secret.

## Pages

Only `/login` and `/register` are reachable without an account. Every other page requires the
`prowider_session` cookie; visitors without it are redirected to `/login` (HTTP 307) by `proxy.ts`.
If a cookie is stale/invalid, the first API call returns `401` and the client redirects to `/login`.

- **`/register`** - creates a `User` (`name`, unique lowercase `email`, `scrypt` password hash), starts a
  session, sets the `prowider_session` cookie, and queues a welcome email through BullMQ; then opens the
  protected dashboard.
- **`/login`** - verifies email/password and starts a new database-backed session. **Sign out** in the
  sidebar or `/account` deletes the session and clears the cookie.
- **`/account`** - protected account page. Shows profile details, a **Provider lead email** section to
  link the account to Provider 1–8 (provider lead emails then go to the registered email), a **Send test
  email** button, and email delivery history (`welcome`, `test`, `enquiry-received`) with status,
  attempts, retry button for failed emails, and last error.
- **`/request-service`** - enquiry form for signed-in users. All fields are required and validated on the client and
  server. A successful response shows the enquiry ID, status (`Registered` or `Pending` with reason) and a
  link to the live dashboard. Duplicate mobile + service shows an error.
- **`/dashboard`** – summary stats and all provider sections. Each section shows name, services, active and
  subscription badges, monthly lead quota, total leads received, used this month, remaining quota, a
  quota bar, `Subscribe / Renew` checkout action, and the lead list with search, service filter and
  pagination. The page connects to the Socket.IO admin room and refreshes provider summaries and lead
  lists automatically when events arrive (with a `Live` / `Reconnecting` indicator and manual refresh).
- **`/test-tools`** – restricted by the test tools key. The key is verified against the backend and kept
  only in `sessionStorage` for the tab. The panel provides lead generation (1/10/20 simultaneous), payment
  simulation, payment event history, quotas, pending allocations, pending-allocation retry, notification
  retry with status/errors, and a quota reset helper.

## API documentation

All request and response bodies are JSON. Unless noted, errors return `{ "error": "message" }` with a 4xx
or 503 status.

### Authentication and account endpoints

Authentication uses the `prowider_session` HttpOnly cookie. Send it as `Cookie` on account requests; the
Next.js `/api/*` proxy forwards request cookies and response `Set-Cookie` headers. Passwords are hashed
with `scrypt` and never returned in responses.

| Method & path | Description |
| --- | --- |
| `POST /api/auth/register` | Body: `{ "name", "email", "password" }`. Validates name, email format and password length (8–200), lowercases email, creates the `User` plus session cookie and queues a welcome `EmailLog` job. Returns `201` with `{ user, message, emailQueued }`, or `409 EMAIL_EXISTS` / `400`. |
| `POST /api/auth/login` | Body: `{ "email", "password" }`. Creates a new session cookie. Returns `200` with `{ user }`, `401 INVALID_CREDENTIALS` or `400`. |
| `POST /api/auth/logout` | Deletes the current session row and returns `200 { "ok": true }` with a clearing cookie. |
| `GET /api/auth/me` | Returns `200 { "user": { id, name, email, role, createdAt } }` for the current session, otherwise `401`. |
| `GET /api/account/emails` | Authenticated. Returns the latest 25 account `EmailLog` entries with `status` (`PENDING` / `QUEUED` / `SENT` / `FAILED`), `attempts`, `lastError`, `sentAt`, `createdAt`. |
| `POST /api/account/test-email` | Authenticated. Queues a test email to the signed-in user's email through BullMQ (`202 { queued, email, message }`). Returns `503` if SMTP is not configured. |
| `POST /api/account/emails/:id/retry` | Authenticated. Resets a failed/pending email for this user to `PENDING`, queues it again on BullMQ and returns `202 { queued, message }`. Another user's email returns `404`. |
| `PATCH /api/account/provider` | Authenticated. Body `{ "providerId": 1 }` or `{ "providerId": null }`. Links the account to one provider (or unlinks it) so that provider's lead notifications go to this user's registered email. Returns `200 { user, message }`, `404` for an unknown provider, or `409` if another account already owns that provider. |
| `GET /api/realtime-token` | Authenticated. Returns a short-lived HMAC-signed `{ token, expiresAt }` used in the Socket.IO handshake `auth.token`. |

### Authenticated endpoints

**Every endpoint below requires a valid `prowider_session` cookie.** Unauthenticated requests receive
`401 { "error": "Authentication required. Please sign in or create an account." }` — including
`/api/dashboard/*`, `/api/providers*`, `/api/enquiries*`, `/api/payment/*`, `/api/subscribe` and
`/api/test-tools/*`. The only unauthenticated APIs are `/health`, `/api/auth/register`,
`/api/auth/login`, `/api/auth/logout` and `/api/auth/me`.

| Method & path | Description |
| --- | --- |
| `GET /health` | Health check: `{ "status": "ok" }` |
| `POST /api/enquiries` | Submit an enquiry. Body: `{ "customer": string, "mobile": string, "city": string, "serviceId": 1\|2\|3, "description": string }`. Returns `201` with `{ id, status, reason, message }`. `status` is `Registered` when three providers were assigned or `Pending` with a recorded `reason`. Returns `400` for validation errors, `409` for a duplicate mobile + service, `503` on database failure. |
| `POST /api/subscribe` | Creates a `PENDING` payment record for `{ "providerId": 4 }` or `{ "providerId": "provider_4" }` and returns `201` with `{ success, paymentId, status, amount, currency }`. Never activates the subscription. |
| `POST /api/payment/create-order` | Creates a server-priced Razorpay TEST order (INR 100 = `10000` paise) and a `PENDING` Payment row. Returns `201` with `{ paymentId, orderId, amount, currency, keyId, status }`. The client cannot choose the amount. |
| `POST /api/payment/verify` | Verifies a Razorpay Checkout success response. Body: `{ "providerId": "provider_4" \| 4, "razorpay_order_id", "razorpay_payment_id", "razorpay_signature" }`. On success returns `200` with `{ success, paymentId, razorpayPaymentId, status: "SUCCESS", subscriptionStatus, monthlyLimit, used, remaining, alreadyProcessed }`. Error codes: `400 INVALID_INPUT / INVALID_SIGNATURE / ORDER_MISMATCH / AMOUNT_MISMATCH`, `403 PROVIDER_MISMATCH`, `404 NOT_FOUND`, `409 PAYMENT_NOT_SUCCESSFUL / PAYMENT_NOT_CAPTURED / ALREADY_PAID / PAYMENT_CONFLICT`, `502 GATEWAY_ERROR`, `503 NOT_CONFIGURED / DATABASE_ERROR`. |
| `GET /api/payment/status/:id` | Returns `{ status, subscriptionStatus, razorpayPaymentId, amount, currency }` for a payment record. |

### Read endpoints

| Method & path | Description |
| --- | --- |
| `GET /api/dashboard/stats` | `{ total, registered, pending, thisMonth }` |
| `GET /api/providers` | List providers with `services`, `monthlyLimit`, `totalLeadsReceived`, `used`, `remaining`. Filters: `search`, `service` (numeric ID), `active` (`true`/`false`), `quota` (`available`/`exhausted`), `sort` (`name`/`leads`/`remaining`), `page`, `limit` (max 100). |
| `GET /api/providers/:id` | One provider with current-month counters and services |
| `GET /api/providers/:id/leads` | Paginated lead assignments for a provider. Filters: `search` (customer, mobile, city, description, ID), `service` (numeric ID), `page`, `limit`. Each item includes `receivedAt` and nested `enquiry` with customer, mobile, city, service, description and status. |
| `GET /api/enquiries` | Paginated enquiries with assignments and notification state. Filters: `search`, `service`, `status` (`Registered`/`Pending`), `city`, `from`, `to` (`YYYY-MM-DD`), `sort` (`newest`/`oldest`), `page`, `limit`. |
| `GET /api/enquiries/:id` | One enquiry with assignments, provider details, notification and pending reason |

### Protected test-tools endpoints

Every `/api/test-tools/*` request requires **both** a signed-in session cookie and the header
`x-test-tools-key: <TEST_TOOLS_KEY>`. A visitor with a key but no account gets `401`, and a signed-in
user with a missing/invalid key also gets `401`; if `TEST_TOOLS_KEY` is not configured, requests return
`503`. The `/test-tools` page itself is behind the login redirect.

| Method & path | Description |
| --- | --- |
| `GET /api/test-tools/payments` | Recent payment records with order/payment IDs and complete event history (latest 25) |
| `POST /api/test-tools/payments/simulate` | Body: `{ "providerId": "provider_4" \| 4, "outcome": "success" \| "failed" \| "invalid-signature" }`. Creates a pending simulated payment, signs the callback with `HMAC-SHA256(orderId + "\|" + paymentId, TEST_PAYMENT_SECRET)`, validates it and applies the result through the same idempotent handler as real payments. `invalid-signature` sends a corrupted signature and returns `{ success: false, rejected: true, providerUnchanged: true, validation: { code: "INVALID_SIGNATURE" } }` without changing any record. |
| `POST /api/test-tools/payments/duplicate` | Body: `{ "providerId": "provider_4" \| 4, "paymentId"?: "<payment record id>" }`. Replays the latest simulated callback for that provider with the same event ID. Returns `outcome: "DUPLICATE"` (or `ALREADY_PROCESSED`) and does not reset the quota or add another event. |
| `GET /api/test-tools/notifications` | Notification status counts and latest 30 notification records with provider, lead and last error |
| `POST /api/test-tools/notifications/retry` | Requeues all `FAILED` notifications (`status=PENDING`, `attempts=0`), runs the delivery pass immediately if SMTP is configured, and returns reset/processed/sent/failed/skipped counts plus a message. Assignments and quotas are untouched. |
| `POST /api/test-tools/retry-pending` | Re-runs allocation for all `Pending` enquiries oldest first through the same transactional allocation function. Returns `{ processed, registered, pending, failed, skipped, failures }`. |
| `POST /api/test-tools/providers/:id/reset-quota` | Sets the provider's current-month `used` to `0` and remaining quota to its monthly limit. Used for local testing; does not change assignments or `totalLeadsReceived`. |

The assignment lists `POST /api/webhook/payment-success` for the simulated payment gateway callback. This
project intentionally does **not** expose a public webhook endpoint (the project requirement was to run
the payment flow without webhooks). The equivalent signature validation, duplicate processing, failed
payment handling and event history are implemented by the protected test-tools simulation endpoints above,
which call the same `applyPaymentResult` transaction used by Razorpay Checkout verification. If a literal
webhook URL is required later, it can be added as a thin route that validates the shared-secret signature
and calls the same handler.

### Socket.IO

The Socket.IO server shares the backend HTTP server and uses WebSocket transport. The handshake requires
authentication: `frontend/lib/realtime.ts` obtains a short-lived token from `GET /api/realtime-token` and
passes it as `io(socketUrl, { auth: { token } })`. The backend verifies the HMAC signature and expiry with
`AUTH_SECRET` and checks that the user still exists; connections without a valid token fail with
`connect_error: unauthorized`.

| Direction | Event | Meaning |
| --- | --- | --- |
| Client → server | `join-admin-dashboard` | Join the dashboard room (used by `/dashboard`); receives `enquiry-updated` and `provider-updated` |
| Client → server | `join-provider-room(providerId)` | Join `provider_<id>`; receives `new-lead-assigned` and `provider-updated` |
| Server → client | `enquiry-updated` | An enquiry was allocated (`Registered`) or left `Pending`; dashboard reloads data |
| Server → client | `new-lead-assigned` | A new lead was assigned to a provider room |
| Server → client | `provider-updated` | A provider subscription/quota changed; dashboard reloads data |

Events originate from `pg_notify('prowider_dashboard', ...)` inside the transaction that performs the
change, so notifications are delivered only after commit. The API and worker processes both relay events
through Socket.IO.

## Database design

Models in `backend/prisma/schema.prisma`:

- **`Service`** – `id`, unique `name`.
- **`Provider`** – `id`, `name`, `active`, `subscriptionStatus`, `monthlyLimit` (10), counters
  `totalLeadsReceived`, `remainingQuota`, `quotaMonth`, and relations to offered services, assignments,
  quotas and payments.
- **`ProviderService`** – composite primary key `(providerId, serviceId)` defines which services each
  provider offers.
- **`AllocationRule`** – one row per service persisted in the database: `mandatoryProviderId`,
  optional `secondMandatoryProviderId`, `rotationPool` (comma-free digit string of provider IDs) and
  `rotationIndex` cursor. Seeded rules:
  - Service 1: mandatory Provider 1; rotation pool 2,3,4 (two selected)
  - Service 2: mandatory Provider 5; rotation pool 6,7,8 (two selected)
  - Service 3: mandatory Providers 1 and 4; rotation pool 2,3,5,6,7,8 (one selected)
- **`Enquiry`** – `id` unique cuid, `customer`, `mobile`, `city`, `description`, `serviceId`, optional
  `userId` (the signed-in user who submitted it, `ON DELETE SET NULL`), `status` (`Pending` /
  `Registered`), `reason`, `createdAt`. Composite primary key `(mobile, serviceId)` enforces the duplicate
  rule at database level; simultaneous duplicates fail with a unique violation.
- **`Assignment`** – links an enquiry to a provider with `receivedAt`; unique
  `(enquiryId, providerId)` prevents assigning the same lead to the same provider twice. A unique
  `assignmentId` on `Notification` gives each assignment one notification job.
- **`MonthlyQuota`** – composite primary key `(providerId, month)` with `used`, storing current usage
  per UTC calendar month (`YYYY-MM`). Current usage is read from this table for dashboard counters.
- **`Payment`** – provider payment record: `id`, `providerId`, `status` (`PENDING` / `SUCCESS` /
  `FAILED`), `amount` (default `10000` paise), `currency` (`INR`), unique nullable `razorpayOrderId`,
  unique nullable `razorpayPaymentId`, timestamps.
- **`PaymentEvent`** – payment event history: `id` (event ID, e.g. Razorpay payment ID or simulated
  event ID), `paymentId`, `status` (`SUCCESS` / `FAILED`), `createdAt`. The primary key on `id` is the
  core duplicate-event guard.
- **`Notification`** – delivery job for an assignment: `assignmentId` unique, `status`
  (`PENDING` / `QUEUED` / `SENT` / `FAILED`), `attempts`, `lastError`, `queuedAt` (set when claimed for
  BullMQ delivery and cleared on completion/failure).
- **`User`** – account record: `id`, `name`, unique `email`, `passwordHash` (scrypt salt + hash), `role`
  (default `USER`), optional unique `providerId` (links the account to one provider for provider lead
  emails), timestamps; relations to `Session`, `EmailLog` and submitted `Enquiry` rows.
- **`Session`** – database-backed login session: `id`, unique `tokenHash` (SHA-256 of the random cookie
  token; the raw token is never stored), `userId`, `expiresAt`, `createdAt`; cascades on user delete.
- **`EmailLog`** – user email job/history: `id`, optional `userId`, `to`, `subject`, `template`
  (`welcome` / `test` / `enquiry-received`), optional `payload` JSON (enquiry summary), `status`
  (`PENDING` / `QUEUED` / `SENT` / `FAILED`), `attempts`, `lastError`, `sentAt`, timestamps.

Migrations live in `backend/prisma/migrations/` and are applied with `prisma migrate deploy`; seeding is
idempotent (`upsert`) so data remains intact across restarts.

## Lead distribution and concurrency

`backend/src/services/allocation.ts` performs allocation inside a PostgreSQL transaction with
`SERIALIZABLE` isolation (retrying serialization/deadlock errors up to 8 times with a short backoff):

1. Lock the `Enquiry` row with `SELECT ... FOR UPDATE` and return immediately if its status is not
   `Pending` (idempotent retries).
2. Lock the service's `AllocationRule` row and validate the persisted rule data.
3. Lock all candidate `Provider` rows in ascending ID order to avoid deadlocks.
4. Compute eligibility: provider is `active`, offers the enquiry's service, and current-month usage is
   below `min(monthlyLimit, 10)`.
5. Check mandatory providers first. If any mandatory provider is unavailable, or not enough rotation
   providers are eligible, update the enquiry with a descriptive `reason` and leave it `Pending` with no
   assignments or quota changes.
6. Otherwise pick the required number of rotation providers starting at `rotationIndex`, assign the
   three providers, increment `MonthlyQuota.used` atomically (upsert + check), increment
   `totalLeadsReceived`, update `remainingQuota`, create `Assignment` rows with pending `Notification`
   jobs, advance `rotationIndex` after the last selected provider, mark the enquiry `Registered`, and
   publish an `allocated` event via `pg_notify` — all in the same transaction.
7. Commit. Any failure rolls back the whole lead/allocation/quota/notification change.

Enquiry submission (`POST /api/enquiries`) runs the insert and `allocate()` in one transaction. Because
`(mobile, serviceId)` is the `Enquiry` primary key, concurrent duplicate submissions are stopped by
the database; one succeeds and the others return `409`. Every unique constraint, lock and quota check is
enforced in PostgreSQL, not only in the frontend.

Retries (`retryPendingAllocations` and the allocation worker) call the same `allocate()` inside a
transaction after locking the enquiry and re-checking `status === 'Pending'`, so overlapping workers or
manual retries cannot create duplicate assignments or double-increment quotas.

The isolated test suite submits simultaneous batches of 1, 10 and 20 enquiries and asserts that every
registered enquiry has exactly three distinct assignments and no provider exceeds the monthly quota.

## Payment verification, signature security and duplicate events

The production-style flow uses Razorpay TEST Standard Checkout with server-side verification and no
webhooks:

1. The provider clicks **Subscribe / Renew**. The button is disabled and shows `Processing...` while the
   flow runs.
2. `POST /api/payment/create-order` creates a Razorpay order for the fixed server-side price of
   `10000` paise (INR 100) and stores a `PENDING` `Payment` with the `razorpayOrderId`. Only `keyId` is
   returned to the browser; `RAZORPAY_KEY_SECRET` never leaves the backend.
3. The browser opens Razorpay Checkout using the returned order ID, amount, currency and key ID.
4. On success the browser sends `razorpay_order_id`, `razorpay_payment_id` and `razorpay_signature` plus
   the provider ID to `POST /api/payment/verify`.
5. The backend validates the signature as
   `HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)` using a
   timing-safe comparison, then fetches the payment from Razorpay and verifies that it belongs to the
   same order, matches the stored amount and currency, and is captured (`status === "captured"` and
   `captured === true`). Authorized or failed payments are rejected and never activate a subscription.
6. Only after those checks does the backend call `applyPaymentResult()` inside a serializable
   transaction. It locks the `Payment` row, inserts a `PaymentEvent` with the payment ID as primary key,
   sets the Payment to `SUCCESS` with `razorpayPaymentId`, resets the provider's current-month quota to
   `0`, activates the provider (`subscriptionStatus: "ACTIVE"`, `monthlyLimit: 10`,
   `remainingQuota: 10`) and publishes `provider-updated` after commit.

**Duplicate and concurrent callbacks.** The first callback inserts the `PaymentEvent` and applies the
quota reset/activation. A repeated or concurrent callback for the same event ID hits the event primary
key (or the locked payment lookup returns `ALREADY_PROCESSED`/`DUPLICATE`), so the quota is not reset a
second time and no extra event row is created. A different payment ID for an already-paid order is
rejected with `409 ALREADY_PAID`/`PAYMENT_CONFLICT`.

**Failed payments.** Razorpay Checkout failures are reported in the UI and leave the provider
unchanged. Simulated failed payments create/update a `FAILED` Payment and record one `PaymentEvent`, but
never activate the provider or reset quota. Replaying a failed simulated callback returns `DUPLICATE`
without adding another event.

**Simulated callbacks (webhook-equivalent testing).** `/test-tools` calls the protected
`/api/test-tools/payments/*` endpoints. `simulate` generates an order ID and payment ID, signs them with
`HMAC-SHA256(orderId|paymentId, TEST_PAYMENT_SECRET)`, validates the signature and routes the result
through `applyPaymentResult()`. `invalid-signature` corrupts the signature and verifies that it is
rejected before any database change. `duplicate` replays the last simulated event for the provider.
The test tools API is disabled without `TEST_TOOLS_KEY` and rejects ordinary visitors with `401`; the
UI only unlocks after the key is validated against the API. Payment events and records are visible in
the test panel's **Payment event history** table and via `GET /api/test-tools/payments`.

## Email delivery with BullMQ and notification recovery

Each assignment receives a `Notification` row (`PENDING`) in the same transaction as the assignment.
The notification loop (`src/workers/loops.ts`, started by `src/workers/notifications.ts` or inside the API
when `RUN_WORKERS=true`) polls pending/failed notifications every 60 seconds:

1. When `REDIS_URL` is configured, each eligible row is claimed atomically (`status = QUEUED`,
   `queuedAt = now`) and added to the BullMQ queue `prowider-emails`. **A successful enquiry also kicks
   `processNotificationJobs()` immediately after its transaction commits**, so provider emails are queued
   right away instead of waiting for the next poll. Rows left `QUEUED` for more than ten minutes (for
   example after a worker crash) are reset to `PENDING` and reclaimed.
2. The BullMQ worker (`EmailQueue`/`Worker` in `src/services/email-queue.ts`, concurrency 2) sends the
   email and updates the row: `SENT` with `attempts + 1` on success. On a failed attempt it records
   `lastError` and `attempts + 1` and throws so BullMQ retries (5 attempts, exponential backoff from 10
   seconds). While BullMQ still has retry attempts left the row stays `QUEUED` (not `FAILED`), so the
   60-second poller cannot claim it again and send a duplicate email; only the final failed attempt marks
   it `FAILED` (and clears `queuedAt`). Missing provider addresses (`PROVIDER_EMAILS`) and SMTP errors are
   recorded the same way.
3. Provider notification recipient resolution (in priority order):
   1. the **registered user linked to the assignment's provider** (`User.providerId == providerId`),
   2. `PROVIDER_EMAILS[providerId]` (optional static JSON fallback),
   3. the **registered email of the user who submitted the enquiry** (`Enquiry.userId → User.email`).
   The submitter fallback means a provider notification still reaches a real registered inbox when no
   provider-specific account is linked, and requeueing previously failed notifications delivers them to
   the submitter's email instead of failing again. Only legacy enquiries with no submitter account and
   no provider/fallback mapping are marked `FAILED` (`attempts = 5`) without wasting retries; after
   linking a provider account or configuring `PROVIDER_EMAILS`, **Retry failed notifications** in
   `/test-tools` requeues them.
4. Failed notifications (after all retries) can be requeued from `/test-tools` or via
   `POST /api/test-tools/notifications/retry`; retrying resets only delivery fields (`FAILED` → `PENDING`,
   `attempts = 0`, `lastError = null`) and never creates assignments, modifies quotas or duplicates leads.
   A leftover/duplicate queue job that sees `attempts >= 5` is skipped without resetting the row.
5. Without `REDIS_URL` (local development or isolated tests) the same loop uses the original direct
   SMTP path as a fallback.

**Account emails.** Registration, enquiry submission and `/account` create an `EmailLog` row first, then
enqueue a BullMQ job with a stable job ID `email-<logId>`. `welcome`, `test` and `enquiry-received`
(the submitting user's registered email, listing customer, service, city, status and assigned providers)
are always addressed to the account's own registered `email`; the worker updates the log to
`SENT`/`FAILED` and failed logs can be retried via `POST /api/account/emails/:id/retry`. Rows left
`PENDING` during a Redis outage are re-enqueued by the notification loop's `flushPendingEmailLogs()` pass.
A stable `Message-ID` is included per job.

**Delivery path on free-tier hosting.** Railway Free blocks outbound SMTP ports (25/465/587/2525), so the
production BullMQ worker does not open SMTP directly. When `EMAIL_RELAY_URL` and `EMAIL_RELAY_KEY` are
set on the backend, `deliverMail()` posts the message over HTTPS to the frontend's
`/api/email-relay` route on Vercel (protected by `x-email-relay-key`, always sends from the configured
`NOTIFICATION_FROM`/`SMTP_USER`, and validates the payload). Vercel Functions allow outbound ports
465/587, so that route sends through the provided SMTP account using Nodemailer. Local development,
tests and the Docker Compose/VPS deployment use direct SMTP to the configured host. SMTP delivery and
database commits cannot be fully atomic; a crash after SMTP acceptance can cause a duplicate email,
which requires a delivery provider with idempotency support for guaranteed deduplication.

## Testing

Backend (from `backend/`):

```powershell
npm.cmd run typecheck
node tests/run-realtime.mjs
```

The isolated test runner requires a local PostgreSQL reachable from `DATABASE_URL` (it refuses remote
hosts), creates a uniquely named temporary database, applies all migrations (10 currently), seeds it,
starts an API server on port 5501 with SMTP and Redis disabled, runs the test files, and drops the
temporary database. BullMQ/SMTP delivery was additionally verified against a local Redis + Mailpit SMTP
capture server and against the deployed Vercel relay with the real SMTP account. Tests cover:

- `tests/payment-verification.ts` – HMAC signature helper with valid/tampered/malformed signatures
- `tests/subscriptions.ts` – pending subscription creation, verification input validation, webhook route
  absence (`404`)
- `tests/allocation.ts` – transactional allocation, pending → registered transition and repeat-allocation
  idempotency, with rollback
- `tests/dashboard.ts` – provider/enquiry/dashboard read queries and quota exhaustion fixtures, with rollback
- `tests/auth.ts` – registration, password hashing, duplicate/validation errors, session cookies,
  login/logout, authenticated email history, provider association link/unlink and session deletion;
  verifies anonymous access to dashboard/provider/enquiry/test-tools/realtime-token endpoints returns `401`
- `tests/realtime.ts` – Socket.IO token enforcement (unauthorized clients rejected), provider/admin
  routing, pending allocation and retry, concurrent submissions, reconnect data recovery
- `tests/test-panel.ts` – simultaneous batches of 1, 10 and 20 leads: three distinct assignments for
  registered leads, quota limits, no overwrites
- `tests/test-tools.ts` – test-tools key protection, invalid signature rejection without state change,
  successful/failed/duplicate payment simulation, payment event history, notification failure/retry
  without duplicate assignments, provider lead search/service filter/pagination
- `tests/payment-results.ts` – internal payment transitions, quota reset, duplicate/concurrent processing

Frontend:

```powershell
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix frontend run build
```

Manual checks using `/test-tools` (unlock with `TEST_TOOLS_KEY`) cover generating 1/10/20 leads, watching
the dashboard update live in another tab, running payment simulations and duplicate/invalid-signature
tests, viewing quotas/pending allocations/notifications, and retrying failed jobs. Server-side order
creation (`POST /api/payment/create-order`) and Checkout verification (`POST /api/payment/verify`) were
also exercised against Razorpay TEST mode; automated tests do not depend on a real Razorpay payment.

## Free-tier managed deployment (Vercel + Railway + Neon)

The live demo uses this no-server deployment:

- **Frontend** on Vercel (root directory `frontend`), with `BACKEND_URL` and `SOCKET_URL` pointing to
  the Railway service
- **Backend + Socket.IO + in-process workers** on Railway Free: Docker image from `backend/Dockerfile`
  with `RUN_WORKERS=true` and `AUTH_SECRET`; the container runs `prisma migrate deploy`, the idempotent
  seed, the API, the worker loops and the BullMQ email worker on startup
- **PostgreSQL** on Neon Free (direct, non-pooled connection string)
- **Redis** on Railway Free (used by BullMQ; the backend's `REDIS_URL` uses the Redis TCP proxy/private
  address)
- **SMTP egress**: Vercel `/api/email-relay` with `EMAIL_RELAY_KEY` and SMTP variables, called by the
  BullMQ worker through `EMAIL_RELAY_URL`/`EMAIL_RELAY_KEY`

Step-by-step account setup, Railway CLI commands, environment variables and verification are in
[`DEPLOYMENT.md`](DEPLOYMENT.md#option-a--free-tier-managed-deployment-vercel--railway--neon).
`render.yaml` is kept as an optional Render Blueprint alternative (Render may require card
verification for new accounts; Railway does not).

## Production single-host deployment

For a public HTTPS deployment on a VPS, use `docker-compose.prod.yml` with Caddy:

```powershell
Copy-Item deploy/env.production.example deploy/env.production
# Edit deploy/env.production: DOMAIN, POSTGRES_PASSWORD, Razorpay TEST keys and test-tools secrets
docker compose --env-file deploy/env.production -f docker-compose.prod.yml up -d --build
```

Caddy obtains a certificate for `DOMAIN` (a real domain or an `<ip>.sslip.io` hostname), serves the
Next.js frontend, and proxies `/socket.io/*` to the backend. Only ports 80/443 are public; PostgreSQL,
the API and the workers stay on the private Compose network. The full server setup, firewall, backup,
update and smoke-test steps are in [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Docker Compose deployment (local)

From the repository root:

```powershell
$env:RAZORPAY_KEY_ID="rzp_test_..."
$env:RAZORPAY_KEY_SECRET="..."
$env:TEST_TOOLS_KEY="choose_a_strong_key"
$env:TEST_PAYMENT_SECRET="choose_another_strong_secret"
docker compose up --build -d
```

Services:

- `postgres` – PostgreSQL 17 with a persistent `prowider_pgdata` volume
- `backend` – builds `backend/Dockerfile`, applies migrations, seeds initial data and runs the API on
  port 5000
- `allocation-worker` and `notification-worker` – run the compiled/TypeScript workers with the same
  backend image and environment
- `frontend` – builds `frontend/Dockerfile` (Next.js production build) and serves port 3000 with
  `BACKEND_URL=http://backend:5000` and `SOCKET_URL` (default `http://localhost:5000`, override with
  `$env:SOCKET_URL="https://api.your-domain.example"` for a remote host)

Open <http://localhost:3000>. `SOCKET_URL` must be the browser-reachable backend origin (use HTTPS/WSS
behind TLS), while `BACKEND_URL` is the server-to-server URL used by the Next.js proxy. Stop with
`docker compose down`; add `-v` to also remove the database volume.

## Deployment details and submission notes

- **Database**: any PostgreSQL 17 instance (for example Neon, Supabase, Render, Railway or a VPS).
  Set `DATABASE_URL`, then run `npx prisma migrate deploy` and seed with
  `node node_modules/tsx/dist/cli.mjs prisma/seed.ts` (or the compose startup command).
- **Backend**: deploy `backend/Dockerfile` or run `npm ci && npx prisma generate && npm start` on Node 24
  with `HOST=0.0.0.0`, `PORT`, database, Razorpay, test-tools, Redis (`REDIS_URL`), session settings and
  SMTP variables. Ensure WebSocket traffic to `/socket.io/` is supported by the host/proxy. Run both
  workers (the notification worker also starts the BullMQ email worker) alongside the API, or set
  `RUN_WORKERS=true` on a single-service host. Hosts that block outbound SMTP should also set
  `EMAIL_RELAY_URL`/`EMAIL_RELAY_KEY` pointing at the Vercel `/api/email-relay` route.
- **Frontend**: deploy `frontend/Dockerfile` (or `npm ci && npm run build && npm start` on Node 24) with
  runtime env `BACKEND_URL` pointing to the backend and `SOCKET_URL` pointing to the browser-reachable
  backend origin. The Next.js app uses the App Router and proxies `/api/*` (including cookies for auth) so
  the browser talks to the same origin for REST calls. The `/api/email-relay` route uses SMTP variables
  and `EMAIL_RELAY_KEY` only when acting as the mail egress relay for the backend.
- **Security notes**: all service pages, REST endpoints and Socket.IO connections require a signed-in
  user; `/test-tools` actions additionally require the shared key check on the server. Replace all
  example keys before publishing. The Razorpay secret and SMTP credentials must only be set as server
  environment variables and never committed (`.env` files are git-ignored).
- **Live demo URL and GitHub repository**: the deployed frontend is
  <https://prowider-frontend.vercel.app>, the backend is
  <https://prowider-backend-production.up.railway.app> and the public source repository is
  <https://github.com/kumarsauraviit/prowider-assessment>. The deployed frontend reads the Railway
  origin from its `BACKEND_URL` and `SOCKET_URL` environment variables; see
  [`DEPLOYMENT.md`](DEPLOYMENT.md) for the full free-tier and VPS deployment options.

## Assignment requirement checklist

| Requirement | Implementation |
| --- | --- |
| Frontend Next.js (React) | `frontend/` Next.js 16 App Router + React 19 client components |
| Real database, no in-memory/JSON/SQLite | PostgreSQL + Prisma migrations, seed and persistent allocation rules |
| 3 services, 8 providers, quota 10 | `backend/prisma/seed.ts` |
| `/request-service` form + validation + duplicate rule | Next.js form + `POST /api/enquiries` + `@@id([mobile, serviceId])` |
| Mandatory + fair rotation allocation, no duplicates, quota, inactive skip, pending reason | `backend/src/services/allocation.ts` + `AllocationRule` |
| `/dashboard` all providers, quota/total/remaining, lead list, search/filter/pagination | `frontend/app/dashboard/page.tsx` + `components/ProviderSection.tsx` + `/api/providers*` |
| Automatic dashboard updates | Socket.IO + PostgreSQL `LISTEN/NOTIFY` |
| Subscription + payment signature validation, duplicate prevention, failed payments, event history | Checkout order/verify + protected test-tools simulation + `Payment`/`PaymentEvent` |
| Testing functionality protected | `TEST_TOOLS_KEY` required on `/api/test-tools/*` and key gate on `/test-tools` |
| 20 simultaneous leads reliability | Serializable transactions, row locks, unique keys, retry logic + isolated tests |
| Notification failure record + safe retry | `Notification` jobs + notification worker + test-tools retry |
| Basic authentication and user database | `User`, `Session`, `EmailLog` models; `/register`, `/login`, `/account`; `/api/auth/*`; all pages/APIs and Socket.IO require a signed-in user |
| BullMQ background email worker | Redis queue `prowider-emails`; `src/services/email-queue.ts`; SMTP direct or Vercel HTTPS relay when SMTP egress is blocked |
| `/test-tools` panel features | `frontend/components/TestToolsPanel.tsx` |
| Installation, API docs, DB design, allocation/concurrency, webhook security/duplicate explanations | this README |
