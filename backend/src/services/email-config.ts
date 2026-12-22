import nodemailer from 'nodemailer';

export type SmtpConfig = {
  user: string;
  pass: string;
  host: string;
  port: number;
  from: string;
};

export type NotificationConfig = SmtpConfig & {
  addresses: Record<string, string>;
};

export function smtpConfig(): SmtpConfig | null {
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (!user || !pass) return null;
  const rawPort = Number(process.env.SMTP_PORT ?? 587);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 587;
  return {
    user,
    pass,
    host: process.env.SMTP_HOST?.trim() || 'smtp.gmail.com',
    port,
    from: process.env.NOTIFICATION_FROM?.trim() || user,
  };
}

export function providerAddresses(): Record<string, string> | null {
  const rawAddresses = process.env.PROVIDER_EMAILS;
  if (!rawAddresses) return null;
  try {
    const parsed = JSON.parse(rawAddresses);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0),
    );
  } catch {
    return null;
  }
}

export function notificationConfig(): NotificationConfig | null {
  const smtp = smtpConfig();
  const addresses = providerAddresses();
  if (!smtp || !addresses) return null;
  return { ...smtp, addresses };
}

export function createMailTransport(config: SmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 30_000,
  });
}

export type OutgoingMail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId?: string;
};

export function emailRelayConfigured(): boolean {
  return Boolean(process.env.EMAIL_RELAY_URL?.trim() && process.env.EMAIL_RELAY_KEY?.trim());
}

/**
 * Sends a message using the configured delivery path:
 * - EMAIL_RELAY_URL + EMAIL_RELAY_KEY: HTTPS relay (needed on Railway Free, where outbound SMTP is blocked)
 * - otherwise: direct SMTP using the SMTP_* settings (local development, tests, VPS Docker Compose)
 */
export async function deliverMail(config: SmtpConfig, message: OutgoingMail): Promise<void> {
  const relayUrl = process.env.EMAIL_RELAY_URL?.trim();
  const relayKey = process.env.EMAIL_RELAY_KEY?.trim();
  if (relayUrl && relayKey) {
    let response: Response;
    try {
      response = await fetch(relayUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-email-relay-key': relayKey,
        },
        body: JSON.stringify({
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
          ...(message.messageId ? { messageId: message.messageId } : {}),
        }),
        signal: AbortSignal.timeout(35_000),
      });
    } catch (error) {
      throw new Error(
        `Email relay request failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    if (!response.ok) {
      const body = (await response.text().catch(() => '')).slice(0, 200);
      throw new Error(`Email relay failed (${response.status}): ${body}`);
    }
    return;
  }

  const transport = createMailTransport(config);
  try {
    await transport.sendMail({
      from: config.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      ...(message.messageId ? { messageId: message.messageId } : {}),
    });
  } finally {
    transport.close();
  }
}
