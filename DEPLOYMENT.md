# Deployment guide

This project deploys as one Docker Compose stack:

- PostgreSQL 17
- Node.js API + Socket.IO
- Allocation worker
- Notification worker
- Next.js frontend
- Caddy reverse proxy with automatic HTTPS

Caddy serves the frontend and routes `/socket.io/*` directly to the backend, so REST calls and
real-time updates use one public origin.

## Recommended target

A single Linux VPS is the simplest reliable target for this stack because it keeps the API, both
workers, PostgreSQL and WebSockets on one private network. A small instance (2 vCPU, 2 GB RAM,
20 GB disk) is enough for the assessment demo.

Good options: Hetzner CX22, DigitalOcean Basic 2 GB, Linode 2 GB, AWS Lightsail 2 GB, or any
Ubuntu 24.04 server.

You need:

1. A server with a public IPv4 address and ports `22`, `80` and `443` open.
2. Either a domain whose DNS `A` record points at the server, **or** no domain at all: use
   `<server-ip>.sslip.io` (for example `203.0.113.10.sslip.io`). Caddy can obtain a certificate
   for that hostname.
3. SSH access to the server (key or password).
4. The project pushed to a GitHub repository, or copied to the server as an archive.
5. Razorpay TEST mode keys, plus two new random values for `TEST_TOOLS_KEY` and
   `TEST_PAYMENT_SECRET`.

## 1. Prepare the server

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

## 2. Get the code onto the server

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

## 3. Configure production environment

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

Generate secrets on Linux:

```bash
openssl rand -hex 32
```

Generate secrets on Windows PowerShell:

```powershell
[Convert]::ToHexString((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

`deploy/env.production` is git-ignored. Keep it that way.

## 4. Start the stack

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

## 5. Smoke tests

Replace `<DOMAIN>` and `<TEST_TOOLS_KEY>`:

```bash
curl -fsS "https://<DOMAIN>/api/dashboard/stats"
curl -fsS "https://<DOMAIN>/config"
curl -fsS -H "x-test-tools-key: <TEST_TOOLS_KEY>" "https://<DOMAIN>/api/test-tools/notifications"
```

Then in a browser:

1. `/request-service` — submit a lead and confirm it appears on `/dashboard` without refreshing.
2. `/dashboard` — confirm 8 providers, quota counters and lead search/filter/pagination.
3. `/test-tools` — unlock with `TEST_TOOLS_KEY`, generate 10 leads, run a payment simulation and a
   duplicate callback, and retry notifications.
4. `/dashboard` — click **Subscribe / Renew** on a provider and complete a Razorpay TEST payment.

## 6. Updates and backups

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

## Alternative managed platforms

If a VPS is not available, split the stack:

- **Frontend:** Vercel (import the `frontend/` directory, set `BACKEND_URL` and `SOCKET_URL`).
- **Backend + workers:** Render or Railway, using `backend/Dockerfile`. Run three processes:
  API, `src/workers/allocation.ts`, `src/workers/notifications.ts`. WebSockets must be enabled.
- **Database:** Neon, Supabase, Render PostgreSQL or Railway PostgreSQL. Run
  `npx prisma migrate deploy` and the seed command once.

This requires the platform account owner to create the services and provide the public URLs. The
single-VPS Compose path avoids cross-service networking and WebSocket configuration.

## Troubleshooting

- **Caddy certificate fails:** confirm the DNS record resolves to the server and ports 80/443 are
  reachable from the internet. Check `docker compose ... logs caddy`.
- **`/test-tools` says invalid key:** use the exact `TEST_TOOLS_KEY` from
  `deploy/env.production`. See the README troubleshooting section.
- **Dashboard is not live:** confirm `SOCKET_URL` is the public HTTPS origin and that
  `https://<DOMAIN>/socket.io/` reaches the backend through Caddy.
- **Payment order creation fails:** confirm `RAZORPAY_KEY_ID` starts with `rzp_test_` and the secret
  matches the same Razorpay TEST account.
- **Notification worker logs SMTP warnings:** expected when SMTP is not configured. Jobs stay
  retryable from `/test-tools`; configure SMTP to deliver real email.
