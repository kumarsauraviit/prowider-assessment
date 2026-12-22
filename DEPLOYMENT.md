# Deployment guide

This project supports two deployment paths:

- **Option A — Free-tier managed deployment (recommended for this assignment):** Vercel (Next.js
  frontend) + Render (backend, Socket.IO and in-process workers) + Neon (PostgreSQL). No server or
  credit card required.
- **Option B — Single VPS:** Docker Compose + Caddy with automatic HTTPS.

## Option A — Free-tier managed deployment (Vercel + Render + Neon)

### Architecture

| Piece | Platform | Notes |
| --- | --- | --- |
| Frontend | Vercel Hobby | Next.js app from `frontend/`. Proxies `/api/*` server-side to Render |
| Backend | Render Free Web Service | Docker image from `backend/Dockerfile`; API + Socket.IO; `RUN_WORKERS=true` runs both worker loops inside the API process |
| Database | Neon Free | PostgreSQL with no time limit, 1 GB storage, scale-to-zero after 5 minutes |

Render free web services support inbound WebSockets. They spin down after 15 minutes without HTTP
or WebSocket traffic and take about one minute to wake up. A free uptime pinger on `/health` every
5–10 minutes keeps the demo responsive (see step 5).

### Accounts you need

All of these can be created with a GitHub account and do not require a credit card:

1. GitHub (repository hosting + sign-in for the platforms below)
2. [Neon](https://console.neon.tech) (PostgreSQL)
3. [Render](https://dashboard.render.com) (backend)
4. [Vercel](https://vercel.com) (frontend)

### 1. Push the repository to GitHub

The workspace is already a Git repository with a `main` branch. Create an empty GitHub repository
(for example `prowider-assessment`) and push it:

```powershell
git remote add origin https://github.com/<owner>/<repo>.git
git push -u origin main
```

With GitHub CLI installed and logged in:

```powershell
gh repo create <owner>/<repo> --public --source . --remote origin --push
```

### 2. Create the Neon database

1. Sign in at <https://console.neon.tech> with GitHub.
2. Create a project named `prowider` (PostgreSQL 17, region closest to you, for example Singapore).
3. Click **Connect** and turn **Connection pooling** **off** so you copy the **direct** connection
   string, for example:

   ```text
   postgresql://neondb_owner:<password>@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
   ```

   Use the direct connection, not the `-pooler` host: the API uses PostgreSQL `LISTEN`/`NOTIFY` for
   real-time events and runs Prisma migrations at startup. Both need a session connection. Remove
   `channel_binding=require` if Neon adds it and Prisma reports a URL error.
4. Keep this string for Render's `DATABASE_URL`. No manual migration or seed is needed; the
   container runs `prisma migrate deploy` and the idempotent seed before starting the API.

### 3. Deploy the backend on Render

The root `render.yaml` blueprint defines the single free web service with Docker, health check
`/health`, `RUN_WORKERS=true` and the required environment variables.

1. Sign in at <https://dashboard.render.com> with GitHub.
2. Click **New + → Blueprint**, choose the repository, and apply the detected `render.yaml`.
3. Render prompts for the `sync: false` variables. Provide:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | Neon direct connection string from step 2 |
   | `RAZORPAY_KEY_ID` | Razorpay TEST key ID (from `backend/.env`, starts with `rzp_test_`) |
   | `RAZORPAY_KEY_SECRET` | Matching Razorpay TEST key secret |
   | `TEST_TOOLS_KEY` | New random secret, e.g. 64 hex chars |
   | `TEST_PAYMENT_SECRET` | Different new random secret |

   Generate secrets in PowerShell:

   ```powershell
   -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
   ```

   Render supplies `PORT` automatically and the container binds `HOST=0.0.0.0`.
4. Wait for the build and deploy to finish (the first Docker build takes a few minutes). Render shows
   the service URL, for example `https://prowider-backend.onrender.com`.
5. Verify:

   ```powershell
   curl.exe https://prowider-backend.onrender.com/health
   curl.exe https://prowider-backend.onrender.com/api/dashboard/stats
   ```

   `/health` must return `{"status":"ok"}`. The stats call should return the seeded empty dashboard
   (`{"total":0,"registered":0,"pending":0,"thisMonth":0}`).

**Optional:** Render's free service spins down after 15 minutes of inactivity. To avoid the
approximately one-minute cold start (which can make the first Vercel API proxy request time out),
create a free monitor at <https://uptimerobot.com> or <https://cron-job.org> that sends an HTTP GET
to `https://<render-service>/health` every 5–10 minutes. Render gives 750 free instance hours per
workspace per month, which covers one service running continuously (a month has at most 744 hours).

Optional SMTP delivery can be added later in Render → service → **Environment** with `SMTP_USER`,
`SMTP_PASS`, `SMTP_HOST`, `SMTP_PORT`, `NOTIFICATION_FROM` and `PROVIDER_EMAILS` (JSON such as
`{"1":"provider1@example.com"}`). Without SMTP, notification jobs stay retryable from `/test-tools`.

### 4. Deploy the frontend on Vercel

Dashboard method:

1. Sign in at <https://vercel.com> with GitHub and click **Add New → Project**.
2. Import the repository, set **Root Directory** to `frontend`, and keep the **Next.js** framework
   preset.
3. Add these environment variables (Production, Preview and Development):

   | Variable | Value |
   | --- | --- |
   | `BACKEND_URL` | Render service URL, e.g. `https://prowider-backend.onrender.com` (server-to-server proxy) |
   | `SOCKET_URL` | Same Render service URL (browser Socket.IO connection) |

4. Click **Deploy**. Vercel gives a URL such as `https://prowider-frontend.vercel.app`.

CLI method (after running `vercel login`):

```powershell
cd frontend
vercel link --yes --project prowider-frontend
vercel env add BACKEND_URL production
vercel env add SOCKET_URL production
vercel --prod
```

### 5. Verify the public deployment

Replace `<FRONTEND>` with the Vercel URL and `<TEST_TOOLS_KEY>` with the Render secret:

```powershell
curl.exe https://<FRONTEND>/api/dashboard/stats
curl.exe https://<FRONTEND>/config
curl.exe -H "x-test-tools-key: <TEST_TOOLS_KEY>" https://<FRONTEND>/api/test-tools/notifications
```

`/config` must return `{"socketUrl":"https://<render-service>"}`. The test-tools request must return
`200` with the key and `401` without it.

Then in a browser:

1. `/request-service` — submit a lead and confirm it appears on `/dashboard` without refreshing.
2. `/dashboard` — confirm 8 providers, quota counters and lead search/filter/pagination.
3. `/test-tools` — unlock with `TEST_TOOLS_KEY`, generate 10 leads, run a payment simulation and a
   duplicate callback, and retry notifications.
4. `/dashboard` — click **Subscribe / Renew** on a provider and complete a Razorpay TEST payment.

### Free-tier limitations

- **Render Free:** 512 MB RAM, 0.1 CPU, one instance, 750 instance hours per workspace per month,
  spin-down after 15 minutes of no traffic. Local filesystem changes are ephemeral; all state is in
  Neon. Because one service is used, `RUN_WORKERS=true` runs both workers in the API process. Do not
  scale to multiple instances with `RUN_WORKERS=true`; use separate workers instead.
- **Neon Free:** 1 GB storage, 100 compute hours per project per month, scale-to-zero after 5
  minutes. The first database query after idling may take a moment.
- **Vercel Hobby:** intended for personal, non-commercial projects; max function duration limits
  mean the Render service should be kept awake for a smooth demo.

### Updates

Pushing to `main` automatically redeploys Render (Blueprint `autoDeployTrigger: commit`) and Vercel
(if Git integration is connected). If you deployed with the Vercel CLI, run `vercel --prod` again
from `frontend/`.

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

## Troubleshooting

- **Render startup fails with a database URL error:** use the Neon direct connection string (no
  `-pooler`), keep `sslmode=require`, and remove `channel_binding=require` if present.
- **Vercel API calls time out or return 504 on first load:** the Render service was asleep. Wait for
  it to wake (`https://<render-service>/health`), then configure the uptime pinger described above.
- **Caddy certificate fails (VPS):** confirm the DNS record resolves to the server and ports 80/443
  are reachable from the internet. Check `docker compose ... logs caddy`.
- **`/test-tools` says invalid key:** use the exact `TEST_TOOLS_KEY` configured on the backend
  (Render environment variables, or `deploy/env.production` on a VPS). See the README troubleshooting
  section.
- **Dashboard is not live:** confirm `SOCKET_URL` is the public backend origin and that the browser
  can open a WebSocket to `wss://<render-service>/socket.io/` (or `wss://<DOMAIN>/socket.io/` on a
  VPS).
- **Payment order creation fails:** confirm `RAZORPAY_KEY_ID` starts with `rzp_test_` and the secret
  matches the same Razorpay TEST account.
- **Notification worker logs SMTP warnings:** expected when SMTP is not configured. Jobs stay
  retryable from `/test-tools`; configure SMTP to deliver real email.
