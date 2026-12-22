import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const MAX_BODY_CHARS = 128 * 1024;

function keysMatch(supplied: string, configured: string): boolean {
  const a = crypto.createHash('sha256').update(supplied).digest();
  const b = crypto.createHash('sha256').update(configured).digest();
  return crypto.timingSafeEqual(a, b);
}

function isEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(value);
}

/**
 * Server-to-server SMTP relay used by the BullMQ email worker on Railway.
 * Railway's free plan blocks outbound SMTP, while Vercel Functions can reach
 * Gmail SMTP on port 465/587. The route is protected by a shared secret and
 * always sends from the server-configured NOTIFICATION_FROM/SMTP_USER address.
 */
export async function POST(request: Request) {
  const relayKey = process.env.EMAIL_RELAY_KEY;
  if (!relayKey) {
    return Response.json({ error: 'Email relay is not configured.' }, { status: 503 });
  }
  const supplied = request.headers.get('x-email-relay-key') ?? '';
  if (!supplied || !keysMatch(supplied, relayKey)) {
    return Response.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  if (!smtpUser || !smtpPass) {
    return Response.json({ error: 'SMTP credentials are not configured.' }, { status: 503 });
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return Response.json({ error: 'Unable to read request body.' }, { status: 400 });
  }
  if (raw.length > MAX_BODY_CHARS) {
    return Response.json({ error: 'Email payload is too large.' }, { status: 413 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'Invalid JSON.' }, { status: 400 });
  }

  const to = body.to;
  const subject = typeof body.subject === 'string' ? body.subject.replace(/[\r\n]+/g, ' ').trim() : '';
  const text = typeof body.text === 'string' ? body.text : '';
  const html = typeof body.html === 'string' ? body.html : undefined;
  const messageId =
    typeof body.messageId === 'string' && /^<[^<>\s]+@[^<>\s]+>$/.test(body.messageId)
      ? body.messageId
      : undefined;

  if (!isEmail(to) || !subject || subject.length > 250 || !text || text.length > 40_000) {
    return Response.json({ error: 'Provide a valid to, subject and text.' }, { status: 400 });
  }
  if (html !== undefined && html.length > 80_000) {
    return Response.json({ error: 'HTML body is too large.' }, { status: 400 });
  }

  const host = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  const rawPort = Number(process.env.SMTP_PORT ?? 587);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 587;
  const from = process.env.NOTIFICATION_FROM?.trim() || smtpUser;

  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user: smtpUser, pass: smtpPass },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 30_000,
  });

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject,
      text,
      ...(html ? { html } : {}),
      ...(messageId ? { messageId } : {}),
    });
    return Response.json({ ok: true, messageId: info.messageId });
  } catch (error) {
    console.error('Email relay SMTP delivery failed', error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return Response.json({ error: 'SMTP delivery failed.' }, { status: 502 });
  } finally {
    transport.close();
  }
}
