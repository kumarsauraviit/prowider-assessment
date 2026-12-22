# Deployment guide

This project supports these deployment paths:

- **Option A — Free-tier managed deployment (used for the live demo):** Vercel (Next.js
  frontend) + Railway (backend, Socket.IO and in-process workers) + Neon (PostgreSQL). No server to
  manage and no credit card required.
- **Option B — Single VPS:** Docker Compose + Caddy with automatic HTTPS.
- **Option C — Render Blueprint (optional alternative):** `render.yaml` defines the same backend as a
  Render Docker web service. Render may require payment-method verification for new accounts before
  creating any service, even on the free plan.

## Live deployment

| Piece | URL |
| --- | --- |
| Frontend (demo) | <https://prowider-frontend.vercel.app> |
| Backend API / Socket.IO | <https://prowider-backend-production.up.railway.app> |
| Health check | <https://prowider-backend-production.up.railway.app/health> |
| Source repository | <https://github.com/kumarsauraviit/prowider-assessment> |

## Option A — Free-tier managed deployment (Vercel + Railway + Neon)

### Architecture

| Piece | Platform | Notes |
| --- | --- | --- |
| Frontend | Vercel Hobby | Next.js app from `frontend/`. Proxies `/api/*` server-side to Railway |
| Backend | Railway Free | Docker image from `backend/Dockerfile`; API + Socket.IO; `RUN_WORKERS=true` runs both worker loops inside the API process |
| Database | Neon Free | PostgreSQL; the container runs migrations and the idempotent seed at startup |

Railway publishes the backend on a public HTTPS origin (`*.up.railway.app`) and supports inbound
WebSocket connections, so the browser connects to Socket.IO over `wss://`. The Next.js app serves the
same-origin REST proxy and the browser opens the Socket.IO connection directly to the Railway URL
returned by `/config`.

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

   Generate secrets in PowerShell:

   ```powershell
   -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
   ```

   ```powershell
   railway variable set DATABASE_URL --stdin --service prowider-backend --skip-deploys
   # repeat for each key: HOST, PORT, RUN_WORKERS, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET,
   # TEST_TOOLS_KEY, TEST_PAYMENT_SECRET
   # or: railway variable set "HOST=0.0.0.0" --service prowider-backend --skip-deploys
   ```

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

Optional SMTP delivery can be added later in Railway → service → **Variables** with `SMTP_USER`,
`SMTP_PASS`, `SMTP_HOST`, `SMTP_PORT`, `NOTIFICATION_FROM` and `PROVIDER_EMAILS` (JSON such as
`{"1":"provider1@example.com"}`). Without SMTP, notification jobs stay retryable from `/test-tools`.
Railway's free plan blocks outbound SMTP on ports 25, 465 and 587; use a transactional email provider
that supports HTTPS/API delivery if you need real mail.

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

4. Click **Deploy**. Vercel gives a URL such as `https://prowider-frontend.vercel.app`.

`frontend/vercel.json` sets the Vercel Function region to `sin1` (Singapore) so the server-side proxy
runs next to the Singapore Railway backend. Change `regions` in that file if your Railway service is in
another region. On the Hobby plan a single function region is allowed.

CLI method (after `vercel login`):

```powershell
cd frontend
vercel link --yes --project prowider-frontend
vercel env add BACKEND_URL production
vercel env add SOCKET_URL production
vercel --prod
```

### 5. Verify the public deployment

Replace `<FRONTEND>` with the Vercel URL and `<TEST_TOOLS_KEY>` with the Railway secret:

```powershell
curl.exe https://<FRONTEND>/api/dashboard/stats
curl.exe https://<FRONTEND>/config
curl.exe -H "x-test-tools-key: <TEST_TOOLS_KEY>" https://<FRONTEND>/api/test-tools/notifications
```

`/config` must return `{"socketUrl":"https://<railway-domain>"}`. The test-tools request must return
`200` with the key and `401` without it.

Then in a browser:

1. `/request-service` — submit a lead and confirm it appears on `/dashboard` without refreshing.
2. `/dashboard` — confirm 8 providers, quota counters and lead search/filter/pagination.
3. `/test-tools` — unlock with `TEST_TOOLS_KEY`, generate 10 leads, run a payment simulation and a
   duplicate callback, and retry notifications.
4. `/dashboard` — click **Subscribe / Renew** on a provider and complete a Razorpay TEST payment.

### Free-tier limitations

- **Railway Free:** $5 of usage credit per calendar month, one project, up to 3 services, one replica
  of up to 0.5 GB RAM / 1 vCPU per service, 3-day log history. Services sleep after 5–10 minutes
  without outbound traffic. The allocation and notification loops run every 60 seconds and query
  PostgreSQL, which produces outbound traffic and normally keeps the service active, but it also
  consumes the monthly credit; if the credit runs out the service stops until the next cycle. Do not
  scale to multiple replicas with `RUN_WORKERS=true`; use separate worker services instead.
- **Neon Free:** 1 GB storage, 100 compute hours per project per month, scale-to-zero after 5
  minutes. The first database query after idling may take a moment. A Neon project on PostgreSQL 18
  works with the included Prisma version; migrations run automatically on container start.
- **Vercel Hobby:** intended for personal, non-commercial projects; serverless functions can cold
  start, so the first API request after a quiet period may be slower.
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
- SMTP values only if you want real provider emails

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
- **`/test-tools` says invalid key:** use the exact `TEST_TOOLS_KEY` configured on the backend
  (Railway variables, Render environment variables, or `deploy/env.production` on a VPS). See the
  README troubleshooting section.
- **Dashboard is not live:** confirm `SOCKET_URL` is the public backend origin and that the browser
  can open a WebSocket to `wss://<railway-domain>/socket.io/` (or `wss://<render-service>/socket.io/`
  or `wss://<DOMAIN>/socket.io/`). Check the browser console and the backend logs.
- **Payment order creation fails:** confirm `RAZORPAY_KEY_ID` starts with `rzp_test_` and the secret
  matches the same Razorpay TEST account, and that the variables are set on the deployed service.
- **Notification worker logs SMTP warnings:** expected when SMTP is not configured. Jobs stay
  retryable from `/test-tools`; configure SMTP to deliver real email (Railway free blocks outbound
  SMTP ports 25/465/587).
