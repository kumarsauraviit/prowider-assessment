import assert from 'node:assert/strict';
import { db } from '../src/db.js';

const base = process.env.TEST_API_URL;
if (!base) throw new Error('Use the isolated test runner');

type Json = Record<string, any>;

const request = async (
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<{ status: number; body: Json; setCookies: string[] }> => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(base + path, { ...init, headers });
  const text = await response.text();
  let body: Json = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  const bag = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies = bag.getSetCookie
    ? bag.getSetCookie()
    : response.headers.get('set-cookie')
      ? [response.headers.get('set-cookie') as string]
      : [];
  return { status: response.status, body, setCookies };
};

const cookieFrom = (setCookies: string[]): string => {
  const raw = setCookies.find((c) => c.startsWith('prowider_session='));
  assert.ok(raw, 'expected a prowider_session cookie');
  return raw.split(';')[0];
};

try {
  const email = `auth-test-${Date.now()}@example.com`;
  const password = 'CorrectHorseBattery99!';

  // Registration creates the user, hashes the password, sets an HttpOnly session cookie,
  // and writes the welcome email log even when Redis is not configured.
  const register = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: '  Auth Test  ', email: email.toUpperCase(), password }),
  });
  assert.equal(register.status, 201, JSON.stringify(register.body));
  assert.equal(register.body.user.email, email);
  assert.equal(register.body.user.name, 'Auth Test');
  assert.equal(register.body.user.role, 'USER');
  assert.equal('passwordHash' in register.body.user, false);
  assert.equal(register.body.emailQueued, false);
  const cookie = cookieFrom(register.setCookies);
  assert.match(register.setCookies.join('\n'), /HttpOnly/i);
  assert.match(register.setCookies.join('\n'), /SameSite=Lax/i);

  const stored = await db.user.findUniqueOrThrow({ where: { email } });
  assert.notEqual(stored.passwordHash, password);
  assert.ok(stored.passwordHash.startsWith('scrypt$'));
  const welcome = await db.emailLog.findFirstOrThrow({ where: { userId: stored.id, template: 'welcome' } });
  assert.equal(welcome.status, 'PENDING');
  assert.equal(welcome.to, email);

  // Session cookie resolves the current user; missing cookie is rejected.
  const me = await request('/api/auth/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, stored.id);
  const anonymousMe = await request('/api/auth/me');
  assert.equal(anonymousMe.status, 401);

  // Every service endpoint must reject visitors who are not signed in, even when
  // they know the test-tools key.
  for (const path of ['/api/dashboard/stats', '/api/providers', '/api/enquiries', '/api/realtime-token']) {
    const response = await request(path);
    assert.equal(response.status, 401, `${path} must require authentication`);
  }
  const anonymousEnquiry = await request('/api/enquiries', {
    method: 'POST',
    body: JSON.stringify({
      customer: 'Anonymous',
      mobile: '9000000000',
      city: 'Test',
      serviceId: 1,
      description: 'Must be rejected',
    }),
  });
  assert.equal(anonymousEnquiry.status, 401);
  const anonymousTools = await request('/api/test-tools/notifications', {
    headers: { 'x-test-tools-key': process.env.TEST_TOOLS_KEY ?? '' },
  });
  assert.equal(anonymousTools.status, 401);
  assert.equal(await db.enquiry.count({ where: { customer: 'Anonymous' } }), 0);

  // A signed-in user can obtain a short-lived realtime token for Socket.IO.
  const realtime = await request('/api/realtime-token', { cookie });
  assert.equal(realtime.status, 200);
  assert.ok(typeof realtime.body.token === 'string' && realtime.body.token.includes('.'));

  // Validation and duplicate email errors.
  const shortPassword = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Bad', email: `short-${Date.now()}@example.com`, password: 'short' }),
  });
  assert.equal(shortPassword.status, 400);
  const duplicate = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Duplicate', email: ` ${email.toUpperCase()} `, password }),
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'EMAIL_EXISTS');
  const invalidEmail = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Bad', email: 'not-an-email', password }),
  });
  assert.equal(invalidEmail.status, 400);

  // Wrong password is rejected; correct credentials create a second session.
  const wrongLogin = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'WrongPassword123!' }),
  });
  assert.equal(wrongLogin.status, 401);
  assert.equal(wrongLogin.body.code, 'INVALID_CREDENTIALS');
  const login = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: email.toUpperCase(), password }),
  });
  assert.equal(login.status, 200);
  const loginCookie = cookieFrom(login.setCookies);
  assert.notEqual(loginCookie, cookie);
  assert.equal((await request('/api/auth/me', { cookie: loginCookie })).status, 200);

  // Provider association: link, reject unknown provider, reject anonymous, unlink.
  const linkProvider = await request('/api/account/provider', {
    method: 'PATCH',
    cookie: loginCookie,
    body: JSON.stringify({ providerId: 3 }),
  });
  assert.equal(linkProvider.status, 200);
  assert.equal(linkProvider.body.user.providerId, 3);
  assert.equal((await request('/api/auth/me', { cookie: loginCookie })).body.user.providerId, 3);
  const unknownProvider = await request('/api/account/provider', {
    method: 'PATCH',
    cookie: loginCookie,
    body: JSON.stringify({ providerId: 999 }),
  });
  assert.equal(unknownProvider.status, 404);
  const anonymousProviderLink = await request('/api/account/provider', {
    method: 'PATCH',
    body: JSON.stringify({ providerId: 3 }),
  });
  assert.equal(anonymousProviderLink.status, 401);
  const unlinkProvider = await request('/api/account/provider', {
    method: 'PATCH',
    cookie: loginCookie,
    body: JSON.stringify({ providerId: null }),
  });
  assert.equal(unlinkProvider.status, 200);
  assert.equal(unlinkProvider.body.user.providerId, null);

  // Account email history is authenticated and shows the welcome email.
  const emailsAnon = await request('/api/account/emails');
  assert.equal(emailsAnon.status, 401);
  const emails = await request('/api/account/emails', { cookie: loginCookie });
  assert.equal(emails.status, 200);
  assert.ok(emails.body.items.some((item: Json) => item.template === 'welcome' && item.status === 'PENDING'));

  // Without SMTP configured, the test-email endpoint reports that the service is unavailable.
  const testEmail = await request('/api/account/test-email', { method: 'POST', cookie: loginCookie });
  assert.equal(testEmail.status, 503);

  // Logout deletes the session and clears the cookie; the old cookie no longer works.
  const logout = await request('/api/auth/logout', { method: 'POST', cookie: loginCookie });
  assert.equal(logout.status, 200);
  assert.match(logout.setCookies.join('\n'), /Max-Age=0/i);
  assert.equal((await request('/api/auth/me', { cookie: loginCookie })).status, 401);
  assert.equal(await db.session.count({ where: { userId: stored.id } }), 1);
  // The original registration session remains valid until it expires or is logged out.
  assert.equal((await request('/api/auth/me', { cookie })).status, 200);
  const finalLogout = await request('/api/auth/logout', { method: 'POST', cookie });
  assert.equal(finalLogout.status, 200);
  assert.equal(await db.session.count({ where: { userId: stored.id } }), 0);

  console.log('Basic authentication, sessions, validation and account email history checks passed.');
} finally {
  await db.$disconnect();
}
