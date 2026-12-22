# Deployment guide

This project supports these deployment paths:

- **Option A — Free-tier managed deployment (used for the live demo):** Vercel (Next.js
  frontend + protected SMTP relay) + Railway (backend, Socket.IO, in-process workers, BullMQ email
  worker, Redis) + Neon (PostgreSQL). No server to manage and no credit card required.
- **Option B — Single VPS:** Docker Compose + Caddy with automatic HTTPS.
- **Option C — Render Blueprint (optional alternative):** `render.yaml` defines the same backend as a
  Render Docker web service. Render may require payment-method verification for new accounts before
  creating any service, even on the free plan.

## Live deployment

| Piece | URL |
| --- | --- |
| Frontend (demo) | <https://prowider-frontend.vercel.app> |
| Create account / sign in | <https://prowider-frontend.vercel.app/register> · <https://prowider-frontend.vercel.app/login> |
| Account and email history | <https://prowider-frontend.vercel.app/account> |
| Backend API / Socket.IO | <https://prowider-backend-production.up.railway.app> |
| Health check | <https://prowider-backend-production.up.railway.app/health> |
| Source repository | <https://github.com/kumarsauraviit/prowider-assessment> |

## Option A — Free-tier managed deployment (Vercel + Railway + Neon)

### Architecture

| Piece | Platform | Notes |
| --- | --- | --- |
| Frontend | Vercel Hobby | Next.js app from `frontend/`. Proxies `/api/*` (including auth cookies) server-side to Railway. Hosts the protected `/api/email-relay` route |
| Backend | Railway Free | Docker image from `backend/Dockerfile`; API + Socket.IO; `RUN_WORKERS=true` runs the allocation loop, notification poller and BullMQ email worker inside the API process |
| Database | Neon Free | PostgreSQL; the container runs migrations (including `User`, `Session`, `EmailLog`) and the idempotent seed at startup |
| Queue | Railway Redis | Redis service for BullMQ email jobs (`REDIS_URL` on the backend) |
| Email egress | Vercel `/api/email-relay` | Railway Free blocks outbound SMTP, so the BullMQ worker posts messages over HTTPS to Vercel, which sends them via Gmail/SMTP on port 587 using the configured credentials |

Railway publishes the backend on a public HTTPS origin (`*.up.railway.app`) and supports inbound
WebSocket connections, so the browser connects to Socket.IO over `wss://`. The Next.js app serves the
same-origin REST proxy (forwarding `Cookie` and `Set-Cookie` for authentication) and the browser opens
the Socket.IO connection directly to the Railway URL returned by `/config`.

### Accounts you need

All of these can be created with a GitHub account and do not require a credit card:

1. GitHub (repository hosting + sign-in for the platforms below)
2. [Neon](https://console.neon.tech) (PostgreSQL)
3. [Railway](https://railway.com) (backend)
4. [Vercel](https://vercel.com) (frontend)

### 1. Push the repository to GitHub

The workspace is already a Git repository with a `main` branch:

```powershell
git remote add origin https://github.com/<owner>/<repo>.git
git push -u origin main
```

With GitHub CLI installed and logged in:

```powershell
gh repo create <owner>/<repo> --public --source . --remote origin --push
```

If the push is rejected because the OAuth token lacks the `workflow` scope, either remove
`.github/workflows/` from the first push or refresh the login with `gh auth refresh -s workflow`.

### 2. Create the Neon database

1. Sign in at <https://console.neon.tech> with GitHub.
2. Create a project named `prowider` in the region closest to your Railway service. Railway free
   services are created in the workspace's default region (for example Southeast Asia / Singapore →
   Neon `aws-ap-southeast-1`; US East / Ohio → Neon `us-east-2`). Co-locating the database with the
   backend matters: every Prisma query adds a round trip, so a cross-region database makes list
   endpoints and parallel page loads much slower.
3. Click **Connect** and turn **Connection pooling** **off** so you copy the **direct** connection
   string, for example:

   ```text
   postgresql://neondb_owner:<password>@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
   ```

   Use the direct connection, not the `-pooler` host: the API uses PostgreSQL `LISTEN`/`NOTIFY` for
   real-time events and runs Prisma migrations at startup. Both need a session connection. Remove
   `channel_binding=require` if Neon adds it and Prisma reports a URL error.
4. Keep this string for Railway's `DATABASE_URL`. No manual migration or seed is needed; the
   container runs `prisma migrate deploy` and the idempotent seed before starting the API.

### 3. Deploy the backend on Railway

1. Sign in at <https://railway.com> with GitHub. A new account starts on the free trial and then
   continues on the **Free** plan ($5 of usage per month). If an older account shows
   "Your trial has expired", select the Free plan from the plans page or create a fresh Railway
   account with the same GitHub login.
2. Install and log in to the Railway CLI:

   ```powershell
   npm install -g @railway/cli
   railway login
   ```

3. Create a project and a service, or add the service to your existing project:

   ```powershell
   cd backend
   railway init --name prowider-backend
   # If a project is already linked, add a service instead:
   # railway add --service prowider-backend
   ```

4. Set these variables on the service (`--skip-deploys` avoids one deploy per variable):

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | Neon direct connection string from step 2 |
   | `HOST` | `0.0.0.0` |
   | `PORT` | `5000` (match the domain target port) |
   | `RUN_WORKERS` | `true` |
   | `RAZORPAY_KEY_ID` | Razorpay TEST key ID (from `backend/.env`, starts with `rzp_test_`) |
   | `RAZORPAY_KEY_SECRET` | Matching Razorpay TEST key secret |
   | `TEST_TOOLS_KEY` | New random secret, e.g. 64 hex chars |
   | `TEST_PAYMENT_SECRET` | Different new random secret |
   | `SMTP_USER` | SMTP account, e.g. the Gmail address |
   | `SMTP_PASS` | SMTP app password (Gmail: 16-character App Password) |
   | `SMTP_HOST` | `smtp.gmail.com` (or your provider host) |
   | `SMTP_PORT` | `587` (STARTTLS) or `465` (implicit TLS) |
   | `NOTIFICATION_FROM` | From address, e.g. the Gmail address |
   | `APP_URL` | Vercel URL, e.g. `https://prowider-frontend.vercel.app` |
   | `SESSION_TTL_DAYS` | `7` (optional) |
   | `AUTH_SECRET` | New random secret (e.g. 64 hex chars) used to sign Socket.IO realtime tokens |
   | `PROVIDER_EMAILS` | Optional static fallback JSON mapping e.g. `{"1":"provider1@example.com"}`. Registered users linked to providers on `/account` take priority; leave unset to use registered provider users only |

   Generate secrets in PowerShell:

   ```powershell
   -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
   ```

   ```powershell
   railway variable set DATABASE_URL --stdin --service prowider-backend --skip-deploys
   # repeat for each key: HOST, PORT, RUN_WORKERS, AUTH_SECRET, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET,
   # TEST_TOOLS_KEY, TEST_PAYMENT_SECRET, SMTP_*, NOTIFICATION_FROM, APP_URL, SESSION_TTL_DAYS
   # or: railway variable set "HOST=0.0.0.0" --service prowider-backend --skip-deploys
   ```

   Create the Redis service and wire it to the backend:

   ```powershell
   railway add --database redis
   # Read REDIS_URL from the new Redis service (it is private: redis.railway.internal:6379)
   railway variable list --service Redis --json
   # If the private address times out from the backend, enable a TCP proxy:
   railway tcp-proxy create --port 6379 --service Redis
   # Build redis://default:<REDISPASSWORD>@<proxy-domain>:<proxy-port> from the Redis
   # service variables and the proxy endpoint, then set it on the backend:
   railway variable set REDIS_URL --service prowider-backend --skip-deploys
   ```

   `EMAIL_RELAY_URL` and `EMAIL_RELAY_KEY` are added after the frontend is deployed (step 5).

5. Deploy from the `backend/` directory. Railway uploads the directory, builds
   `backend/Dockerfile`, applies migrations, seeds the 3 services / 8 providers / allocation rules
   idempotently, starts both in-process workers and serves the API:

   ```powershell
   railway up --service prowider-backend --ci
   ```

6. Generate a public Railway domain and target port 5000 if it is not set automatically:

   ```powershell
   railway domain --service prowider-backend
   # add --port 5000 if the domain's target port is empty
   ```

   Railway prints a URL such as `https://prowider-backend-production.up.railway.app`.
7. Verify:

   ```powershell
   curl.exe https://<railway-domain>/health
   curl.exe https://<railway-domain>/api/dashboard/stats
   ```

   `/health` must return `{"status":"ok"}`. The stats call should return the seeded empty dashboard
   (`{"total":0,"registered":0,"pending":0,"thisMonth":0}`). The first request after a long quiet
   period can take several seconds while the free instance and Neon compute wake.

**Important free-plan limitation:** Railway Free/Trial/Hobby blocks outbound SMTP (ports 25, 465, 587
and 2525), so the BullMQ worker cannot reach Gmail SMTP directly. That is why email delivery uses the
Vercel relay below. Do not leave `SMTP_PASS` in a committed file; keep it in Railway and Vercel
environment variables only.

**Email recipients:** welcome, test and enquiry-confirmation emails go to the account's own registered
email address. Provider lead notifications go to the registered email of the user linked to that
provider on `/account` → **Provider lead email**. `PROVIDER_EMAILS` is only an optional static fallback;
leave it unset unless you want specific providers delivered to fixed addresses. Providers without a
linked user (and no fallback) are recorded as failed with a clear message; after linking a user to that
provider, use **Retry failed notifications** in `/test-tools` to requeue them.

### 4. Deploy the frontend on Vercel

Dashboard method:

1. Sign in at <https://vercel.com> with GitHub and click **Add New → Project**.
2. Import the repository, set **Root Directory** to `frontend`, and keep the **Next.js** framework
   preset.
3. Add these environment variables (Production, Preview and Development):

   | Variable | Value |
   | --- | --- |
   | `BACKEND_URL` | Railway service URL, e.g. `https://prowider-backend-production.up.railway.app` (server-to-server proxy) |
   | `SOCKET_URL` | Same Railway service URL (browser Socket.IO connection) |
   | `SMTP_USER` | Same SMTP account as the backend |
   | `SMTP_PASS` | Same SMTP app password |
   | `SMTP_HOST` | `smtp.gmail.com` (or provider host) |
   | `SMTP_PORT` | `587` or `465` |
   | `NOTIFICATION_FROM` | From address |
   | `EMAIL_RELAY_KEY` | New random secret (e.g. 64 hex chars) shared with the backend |

4. Click **Deploy**. Vercel gives a URL such as `https://prowider-frontend.vercel.app`.
   Test the relay route from PowerShell: a POST without `x-email-relay-key` returns `401`, and a call
   with the key returns `400` for an invalid payload (do not put the key in a public file).

`frontend/vercel.json` sets the Vercel Function region to `sin1` (Singapore) so the server-side proxy
runs next to the Singapore Railway backend. Change `regions` in that file if your Railway service is in
another region. On the Hobby plan a single function region is allowed.

CLI method (after `vercel login`):

```powershell
cd frontend
vercel link --yes --project prowider-frontend
vercel env add BACKEND_URL production
vercel env add SOCKET_URL production
vercel env add SMTP_USER production
vercel env add SMTP_PASS production
vercel env add SMTP_HOST production
vercel env add SMTP_PORT production
vercel env add NOTIFICATION_FROM production
vercel env add EMAIL_RELAY_KEY production
vercel --prod
```

### 5. Connect the BullMQ worker to the Vercel relay

Now that the frontend is live, set these two backend variables and redeploy so the BullMQ worker uses
the HTTPS relay instead of blocked SMTP ports:

```powershell
railway variable set EMAIL_RELAY_URL=https://<FRONTEND>/api/email-relay --service prowider-backend --skip-deploys
railway variable set EMAIL_RELAY_KEY --stdin --service prowider-backend --skip-deploys
railway up --service prowider-backend --ci   # rebuild/redeploy so the new env applies
```

`EMAIL_RELAY_URL` must be the exact production URL ending in `/api/email-relay`, and `EMAIL_RELAY_KEY`
must match the Vercel value. The backend logs `BullMQ email worker started` after redeploy.

### 6. Verify the public deployment

Replace `<FRONTEND>` with the Vercel URL and `<TEST_TOOLS_KEY>` with the Railway secret:

```powershell
curl.exe https://<FRONTEND>/api/dashboard/stats
curl.exe https://<FRONTEND>/config
curl.exe -H "x-test-tools-key: <TEST_TOOLS_KEY>" https://<FRONTEND>/api/test-tools/notifications
```

`/config` must return `{"socketUrl":"https://<railway-domain>"}`. The test-tools request must return
`200` with the key and `401` without it.

Access control checks: while signed out, `/`, `/dashboard`, `/request-service`, `/test-tools` and
`/account` redirect to `/login`, and `/api/dashboard/stats`, `/api/providers`, `/api/enquiries` (GET/POST),
`/api/subscribe`, `/api/payment/create-order` and `/api/test-tools/*` (even with the key) return `401`.
Socket.IO connections without a valid realtime token fail with `unauthorized`.

Then in a browser:

1. `/register` — create an account; the account page should show the profile and the welcome email in
   **Email delivery history**. The status moves from `QUEUED` to `SENT` once the BullMQ worker delivers
   it through the Vercel relay. After registration you land on the protected `/dashboard`.
2. `/account` — click **Send test email** and confirm another `SENT` row appears. Use **Retry** on a
   failed email to requeue it. Sign out and confirm `/` and `/account` redirect to `/login`; sign in
   again to confirm the session cookie works.
3. `/request-service` — submit a lead and confirm it appears on `/dashboard` without refreshing (the
   live Socket.IO indicator should show **Live**).
4. `/dashboard` — confirm 8 providers, quota counters and lead search/filter/pagination.
5. `/test-tools` — unlock with `TEST_TOOLS_KEY`, generate 10 leads, run a payment simulation and a
   duplicate callback, and retry notifications.
6. `/dashboard` — click **Subscribe / Renew** on a provider and complete a Razorpay TEST payment.

Auth cookies are `HttpOnly`, `SameSite=Lax` and `Secure` in production (`NODE_ENV=production` in the
Docker image). The cookie is issued on the Vercel origin because the browser calls `/api/auth/*` through
the Next.js proxy, which forwards `Set-Cookie` from Railway.

### Free-tier limitations

- **Railway Free:** $5 of usage credit per calendar month, one project, up to 3 services, one replica
  of up to 0.5 GB RAM / 1 vCPU per service, 3-day log history. Services sleep after 5–10 minutes
  without outbound traffic. The allocation and notification loops run every 60 seconds and query
  PostgreSQL, which produces outbound traffic and normally keeps the service active, but it also
  consumes the monthly credit; if the credit runs out the service stops until the next cycle. Do not
  scale to multiple replicas with `RUN_WORKERS=true`; use separate worker services instead. Outbound
  SMTP is disabled on Free/Trial/Hobby plans (Pro only), which is why the Vercel HTTPS relay is used.
- **Railway Redis:** the free Redis service sleeps when idle; the first BullMQ operation after a long
  lull may take a few seconds. Using a TCP proxy (`railway tcp-proxy`) is a reliable fallback if the
  private `redis.railway.internal` address times out from the backend.
- **Neon Free:** 1 GB storage, 100 compute hours per project per month, scale-to-zero after 5
  minutes. The first database query after idling may take a moment. A Neon project on PostgreSQL 18
  works with the included Prisma version; migrations run automatically on container start.
- **Vercel Hobby:** intended for personal, non-commercial projects; serverless functions can cold
  start, so the first API request after a quiet period may be slower. The `sin1` function region is
  used for both the API proxy and the SMTP relay; Vercel allows outbound ports 465/587 for Functions.
- **Gmail SMTP:** use a 16-character Google App Password (2-Step Verification required), not the
  normal account password. Google may rate-limit unusual automated sending; for heavier production
  mail use a transactional email API. The relay route is protected by `EMAIL_RELAY_KEY` and always
  sends from the server-configured `NOTIFICATION_FROM`/`SMTP_USER` address.
- **Cold starts:** A sleeping Railway service or Vercel function can make the first request take a
  few seconds. Keep the Railway service active (the worker loops do this) or send periodic `/health`
  requests from an uptime monitor.

### Updates

- **Backend:** from `backend/`, run `railway up --service prowider-backend --ci` again. Pushing to
  GitHub does not auto-deploy the CLI-uploaded service unless the service is connected to the repo in
  the Railway dashboard.
- **Frontend:** run `vercel --prod` from `frontend/`, or connect the GitHub repository in Vercel so
  pushes to `main` deploy automatically.
- **Database:** migrations in `backend/prisma/migrations/` are applied by the backend container on
  every deploy. Back up Neon from the Neon console or with `pg_dump` before large schema changes.

## Option B — Single VPS with Docker Compose + Caddy

### When to use a VPS

A single Linux VPS is the simplest always-on target for this stack because it keeps the API, both
workers, PostgreSQL and WebSockets on one private network. A small instance (2 vCPU, 2 GB RAM,
20 GB disk) is enough for the assessment demo. Good options: Hetzner CX22, DigitalOcean Basic 2 GB,
Linode 2 GB, AWS Lightsail 2 GB, or any Ubuntu 24.04 server.

You need:

1. A server with a public IPv4 address and ports `22`, `80` and `443` open.
2. Either a domain whose DNS `A` record points at the server, **or** no domain at all: use
   `<server-ip>.sslip.io` (for example `203.0.113.10.sslip.io`). Caddy can obtain a certificate
   for that hostname.
3. SSH access to the server (key or password).
4. The project pushed to a GitHub repository, or copied to the server as an archive.
5. Razorpay TEST mode keys, plus two new random values for `TEST_TOOLS_KEY` and
   `TEST_PAYMENT_SECRET`.

### 1. Prepare the server

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git ufw
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

Log out and back in so the Docker group applies. Open the firewall:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw --force enable
```

On cloud providers, also allow `80/tcp` and `443/tcp` in the provider firewall/security group.

### 2. Get the code onto the server

After the repository is pushed:

```bash
git clone https://github.com/<owner>/<repo>.git
cd <repo>
```

Or copy the workspace archive:

```powershell
# On Windows, from the parent directory
tar -czf prowider.tar.gz Prowider
scp prowider.tar.gz <user>@<server-ip>:~
```

Then on the server: `tar -xzf prowider.tar.gz && cd Prowider`.

### 3. Configure production environment

```bash
cp deploy/env.production.example deploy/env.production
nano deploy/env.production
```

Set:

- `DOMAIN` — public hostname without `https://`
- `POSTGRES_PASSWORD` — long URL-safe password
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` — Razorpay TEST keys
- `TEST_TOOLS_KEY`, `TEST_PAYMENT_SECRET` — two different long random values
- `AUTH_SECRET` — long random secret used to sign Socket.IO realtime tokens
- `SMTP_USER`, `SMTP_PASS`, `SMTP_HOST`, `SMTP_PORT`, `NOTIFICATION_FROM` — SMTP account used by the
  BullMQ email worker for welcome/test account emails and provider notifications (Gmail: use a
  16-character App Password)
- `APP_URL=https://<DOMAIN>` — links in account emails
- `PROVIDER_EMAILS` — optional static fallback JSON mapping such as `{"1":"provider1@example.com"}`.
  Leave blank to send provider lead emails only to registered users linked to providers on `/account`

Redis is included in `docker-compose.prod.yml` as a private `redis` service (`REDIS_URL=redis://redis:6379`)
and does not need to be configured in `deploy/env.production`.

Generate secrets on Linux: `openssl rand -hex 32`. On Windows PowerShell:

```powershell
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
```

`deploy/env.production` is git-ignored. Keep it that way.

### 4. Start the stack

```bash
docker compose --env-file deploy/env.production -f docker-compose.prod.yml up -d --build
```

The backend container applies migrations, seeds the initial 3 services / 8 providers / allocation
rules, then starts the API. Caddy obtains the TLS certificate automatically.

Check status and logs:

```bash
docker compose --env-file deploy/env.production -f docker-compose.prod.yml ps
docker compose --env-file deploy/env.production -f docker-compose.prod.yml logs -f backend
docker compose --env-file deploy/env.production -f docker-compose.prod.yml logs -f caddy
```

Open `https://<DOMAIN>`.

### 5. Smoke tests

Replace `<DOMAIN>` and `<TEST_TOOLS_KEY>`:

```bash
curl -fsS "https://<DOMAIN>/api/dashboard/stats"
curl -fsS "https://<DOMAIN>/config"
curl -fsS -H "x-test-tools-key: <TEST_TOOLS_KEY>" "https://<DOMAIN>/api/test-tools/notifications"
```

Then run the same browser checks listed for Option A.

### 6. Updates and backups

Update after pulling new code:

```bash
git pull
docker compose --env-file deploy/env.production -f docker-compose.prod.yml up -d --build
```

Back up PostgreSQL:

```bash
docker compose --env-file deploy/env.production -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U postgres prowider > "prowider-$(date +%F).sql"
```

Restore:

```bash
cat prowider-YYYY-MM-DD.sql | docker compose --env-file deploy/env.production -f docker-compose.prod.yml exec -T postgres \
  psql -U postgres -d prowider
```

## Option C — Render Blueprint (optional)

The repository includes `render.yaml` for a single Render free Docker web service with
`RUN_WORKERS=true`, health check `/health` and prompts for the same backend variables. Create a
Blueprint at <https://dashboard.render.com> and apply the root `render.yaml`.

New Render accounts may be asked to add a payment method for anti-abuse verification before any
service can be created, even when `plan: free`. The Render CLI/API reports `need_payment_info` in that
state (`render blueprints validate render.yaml`). If you do not want to add payment information, use
Option A (Railway) instead; the application configuration is identical.

## Troubleshooting

- **Railway startup fails with a database URL error:** use the Neon direct connection string (no
  `-pooler`), keep `sslmode=require`, and remove `channel_binding=require` if present. Check
  `railway logs --service prowider-backend --lines 100` for migration or seed errors.
- **Railway says "Your trial has expired. Please select a plan":** the workspace is an older
  expired-trial account with no active plan. Select the Free plan in the Railway dashboard or use a
  fresh Railway account; do not add a card unless you want the Hobby plan.
- **Railway says "Free plan resource provision limit exceeded":** the Free plan allows one project.
  Reuse the existing project by adding a service (`railway add --service prowider-backend`), or
  delete an unused project from the dashboard first.
- **Vercel API calls are slow or return 504 on first load:** Railway was asleep or waking, or the
  Vercel function cold-started. Wait for `https://<railway-domain>/health`, then retry. The worker
  loops query PostgreSQL every 60 seconds, which normally keeps the Railway service active.
- **Caddy certificate fails (VPS):** confirm the DNS record resolves to the server and ports 80/443
  are reachable from the internet. Check `docker compose ... logs caddy`.
- **Every page redirects to `/login` / API returns `401 Authentication required`:** all service pages
  and APIs now require an account. Create one at `/register` or sign in at `/login`. For direct API
  calls, send the `prowider_session` cookie returned by `/api/auth/login`; for Socket.IO, pass the token
  from `/api/realtime-token` as `auth.token`.
- **`/test-tools` says invalid key:** use the exact `TEST_TOOLS_KEY` configured on the backend
  (Railway variables, Render environment variables, or `deploy/env.production` on a VPS). The account
  session and key are both required. See the README troubleshooting section.
- **Dashboard is not live:** confirm `SOCKET_URL` is the public backend origin and that the browser
  can open a WebSocket to `wss://<railway-domain>/socket.io/` (or `wss://<render-service>/socket.io/`
  or `wss://<DOMAIN>/socket.io/`). Check the browser console and the backend logs.
- **Payment order creation fails:** confirm `RAZORPAY_KEY_ID` starts with `rzp_test_` and the secret
  matches the same Razorpay TEST account, and that the variables are set on the deployed service.
- **Email job logs `Connection timeout`:** on Railway Free/Trial/Hobby, outbound SMTP is blocked. Keep
  the Vercel `/api/email-relay` route deployed with SMTP variables and set both `EMAIL_RELAY_URL` and
  `EMAIL_RELAY_KEY` on the Railway backend, then redeploy (`railway up`, not just `railway redeploy`,
  after code changes). Check `railway logs` for `Email job completed`.
- **Email stuck in `QUEUED`:** the BullMQ worker is not consuming the queue. Check `railway logs` for
  `BullMQ email worker started` and Redis errors. If `redis.railway.internal` times out, create a TCP
  proxy (`railway tcp-proxy create --port 6379 --service Redis`) and update the backend `REDIS_URL` to
  `redis://default:<REDISPASSWORD>@<proxy-domain>:<proxy-port>`. Also confirm `RUN_WORKERS=true`.
- **No email on a new query / mail going to the wrong address:** every query queues an
  `enquiry-received` confirmation to the **registered email of the user who submitted it** (visible in
  `/account` → Email delivery history). Provider lead emails go to the registered email of the user
  linked to that provider on `/account` → **Provider lead email**; accounts not linked to a provider do
  not receive provider lead mail. `PROVIDER_EMAILS` is only an optional static fallback and should be
  left empty in normal use. If a provider has no linked user/fallback, its notification is marked
  `FAILED` with `No registered user or PROVIDER_EMAILS address is linked to Provider N`; link an account
  to that provider, then click **Retry failed notifications** in `/test-tools` (or call
  `POST /api/test-tools/notifications/retry`) to deliver it. A new enquiry kicks the BullMQ queue
  immediately after commit; the 60-second poller is only a safety net.
- **Want to test retry after a delivery failure?** Failures stay `QUEUED` during BullMQ's automatic
  retries (5 attempts, exponential backoff) and become `FAILED` only after the last attempt. Click
  **Retry failed notifications** in `/test-tools` or call
  `POST /api/test-tools/notifications/retry`; this resets failed rows to `PENDING` and requeues them
  without creating duplicate assignments. Failed account emails can be retried from `/account`.
- **`/api/email-relay` returns 401/503:** the request's `x-email-relay-key` does not match Vercel's
  `EMAIL_RELAY_KEY`, or SMTP variables are missing on the Vercel project. The relay sends from
  `NOTIFICATION_FROM`/`SMTP_USER` only and rejects arbitrary senders/payloads.
- **`/account` redirects to `/login` after signing in:** confirm the Next.js proxy forwards `Cookie` and
  `Set-Cookie` (it does in this repo) and that the cookie is not blocked. On HTTPS origins the backend
  sets `Secure` because `NODE_ENV=production`; local dev over `http://localhost` does not.
- **Gmail rejects the password:** use a Google App Password (16 lowercase letters) with 2-Step
  Verification enabled; a normal account password will fail. Set `SMTP_HOST=smtp.gmail.com` and
  `SMTP_PORT=587` (or `465`).
