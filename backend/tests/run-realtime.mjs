import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

try {
  process.loadEnvFile('.env');
} catch {
  // Environment variables may be supplied by the shell instead of backend/.env.
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required (set backend/.env or the environment)');
const url = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
  throw new Error('The isolated test runner only runs against a local PostgreSQL server');
}

const name = 'prowider_test_' + randomBytes(6).toString('hex');
const adminUrl = new URL(url.toString());
adminUrl.pathname = '/postgres';
adminUrl.search = '';
const admin = new pg.Client({ connectionString: adminUrl.toString() });
let connected = false;
let created = false;
let server;

try {
  await admin.connect();
  connected = true;
  await admin.query(`CREATE DATABASE "${name}"`);
  created = true;
  url.pathname = '/' + name;

  const env = {
    ...process.env,
    DATABASE_URL: url.toString(),
    PORT: '5501',
    TEST_API_URL: 'http://127.0.0.1:5501',
    TEST_TOOLS_KEY: 'isolated-test-tools-key',
    TEST_PAYMENT_SECRET: 'isolated-test-payment-secret',
    // Isolated tests never send real email and do not require a Redis server.
    // Email/BullMQ delivery is verified separately against the deployed stack.
    SMTP_USER: '',
    SMTP_PASS: '',
    SMTP_HOST: '',
    SMTP_PORT: '',
    NOTIFICATION_FROM: '',
    PROVIDER_EMAILS: '',
    REDIS_URL: '',
    APP_URL: 'http://127.0.0.1:3000',
    SESSION_TTL_DAYS: '7',
    AUTH_SECRET: 'isolated-test-auth-secret',
  };
  let testEnv = env;
  const run = (args) => execFileSync(process.execPath, args, { env: testEnv, stdio: 'inherit' });
  run(['node_modules/prisma/build/index.js', 'migrate', 'deploy']);
  run(['node_modules/tsx/dist/cli.mjs', 'prisma/seed.ts']);
  server = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/index.ts'], { env, stdio: 'inherit' });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(env.TEST_API_URL + '/health')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!ready) throw new Error('Test server did not start');
  await new Promise((resolve) => setTimeout(resolve, 1000));

  // Register one shared user for the authenticated test files. The auth test itself
  // creates and logs in its own separate users and also checks unauthenticated access.
  const register = await fetch(env.TEST_API_URL + '/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Test Runner',
      email: `runner-${Date.now()}@example.com`,
      password: 'RunnerPassword123!',
    }),
  });
  if (!register.ok) {
    throw new Error(`Unable to register test runner user (${register.status}): ${await register.text()}`);
  }
  const registerBag = register.headers.getSetCookie
    ? register.headers.getSetCookie()
    : [register.headers.get('set-cookie')];
  const authCookie = (registerBag.find((c) => c && c.startsWith('prowider_session=')) ?? '').split(';')[0];
  if (!authCookie) throw new Error('Test runner session cookie missing');
  const tokenResponse = await fetch(env.TEST_API_URL + '/api/realtime-token', {
    headers: { cookie: authCookie },
  });
  if (!tokenResponse.ok) {
    throw new Error(`Unable to obtain realtime token (${tokenResponse.status})`);
  }
  const { token: socketToken } = await tokenResponse.json();
  if (!socketToken) throw new Error('Realtime token missing');
  testEnv = { ...env, TEST_AUTH_COOKIE: authCookie, TEST_SOCKET_TOKEN: socketToken };

  run(['node_modules/tsx/dist/cli.mjs', 'tests/payment-verification.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/subscriptions.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/allocation.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/dashboard.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/auth.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/realtime.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/test-panel.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/test-tools.ts']);
  run(['node_modules/tsx/dist/cli.mjs', 'tests/payment-results.ts']);
} finally {
  if (server) {
    server.kill();
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (created) {
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } catch (error) {
      console.error('Unable to drop temporary test database', name, error instanceof Error ? error.message : '');
    }
  }
  if (connected) await admin.end().catch(() => {});
}
