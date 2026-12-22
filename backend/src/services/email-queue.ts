import { Queue, Worker, type Job } from 'bullmq';
import type { EmailLog } from '@prisma/client';
import { db } from '../db.js';
import {
  deliverMail,
  providerAddresses,
  smtpConfig,
} from './email-config.js';

export const EMAIL_QUEUE_NAME = 'prowider-emails';

export type EmailJobData =
  | { kind: 'user-welcome'; logId: string }
  | { kind: 'user-test'; logId: string }
  | { kind: 'user-enquiry-received'; logId: string }
  | { kind: 'provider-notification'; notificationId: string };

const JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 10_000 },
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 500 },
};

let emailQueue: Queue<EmailJobData> | null = null;
let emailWorker: Worker<EmailJobData> | null = null;

export function isEmailQueueConfigured(): boolean {
  return Boolean(process.env.REDIS_URL?.trim());
}

function connectionOptions() {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;
  return {
    url,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectTimeout: 10_000,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis operation timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function getEmailQueue(): Queue<EmailJobData> | null {
  if (!isEmailQueueConfigured()) return null;
  if (emailQueue) return emailQueue;
  const connection = connectionOptions();
  if (!connection) return null;
  emailQueue = new Queue<EmailJobData>(EMAIL_QUEUE_NAME, {
    connection,
    defaultJobOptions: JOB_OPTIONS,
  });
  emailQueue.on('error', (error) => {
    console.error('Email queue error', error instanceof Error ? error.message : 'unknown');
  });
  return emailQueue;
}

export async function enqueueEmailLog(logId: string): Promise<boolean> {
  const queue = getEmailQueue();
  if (!queue) return false;
  const jobId = `email-${logId}`;
  try {
    const log = await db.emailLog.findUnique({
      where: { id: logId },
      select: { id: true, template: true, status: true },
    });
    if (!log) return false;
    if (log.status === 'SENT') return true;

    const existing = await withTimeout(queue.getJob(jobId), 4_000);
    if (existing) {
      const state = await withTimeout(existing.getState(), 4_000);
      if (state === 'failed') {
        await withTimeout(existing.remove(), 4_000);
      } else if (state !== 'unknown' && state !== 'completed') {
        await db.emailLog.updateMany({
          where: { id: logId, status: 'PENDING' },
          data: { status: 'QUEUED' },
        });
        return true;
      }
    }

    const kind =
      log.template === 'welcome'
        ? 'user-welcome'
        : log.template === 'enquiry-received'
          ? 'user-enquiry-received'
          : 'user-test';
    const jobName: EmailJobData['kind'] = kind;
    await withTimeout(
      queue.add(
        jobName,
        { kind, logId } as EmailJobData,
        { jobId },
      ),
      6_000,
    );
    await db.emailLog.updateMany({
      where: { id: logId, status: 'PENDING' },
      data: { status: 'QUEUED' },
    });
    return true;
  } catch (error) {
    console.error(
      'Unable to enqueue email',
      logId,
      error instanceof Error ? error.message : 'unknown',
    );
    return false;
  }
}

export async function queueUserEmail(input: {
  userId: string;
  to: string;
  name: string;
  template: 'welcome' | 'test' | 'enquiry-received';
  payload?: Record<string, unknown>;
}): Promise<{ log: EmailLog; queued: boolean }> {
  const serviceName = typeof input.payload?.service === 'string' ? input.payload.service : '';
  const subject =
    input.template === 'welcome'
      ? `Welcome to Prowider, ${input.name}!`
      : input.template === 'enquiry-received'
        ? `New enquiry received${serviceName ? `: ${serviceName}` : ''}`
        : 'Prowider test email';
  const log = await db.emailLog.create({
    data: {
      userId: input.userId,
      to: input.to,
      subject,
      template: input.template,
      ...(input.payload ? { payload: input.payload as object } : {}),
    },
  });
  const queued = await enqueueEmailLog(log.id);
  const current = queued
    ? (await db.emailLog.findUnique({ where: { id: log.id } })) ?? log
    : log;
  return { log: current, queued };
}

export async function listUserEmails(userId: string) {
  const logs = await db.emailLog.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 25,
  });
  return logs.map((log) => ({
    id: log.id,
    to: log.to,
    subject: log.subject,
    template: log.template,
    status: log.status,
    attempts: log.attempts,
    lastError: log.lastError,
    sentAt: log.sentAt?.toISOString() ?? null,
    createdAt: log.createdAt.toISOString(),
  }));
}

/**
 * Re-enqueues user emails that were written to the database while Redis was unavailable
 * (for example during a short Redis restart). Called by the notification loop.
 */
export async function flushPendingEmailLogs(limit = 50): Promise<{ processed: number; queued: number }> {
  if (!isEmailQueueConfigured() || !smtpConfig()) return { processed: 0, queued: 0 };
  const logs = await db.emailLog.findMany({
    where: { status: 'PENDING', attempts: 0 },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  let queued = 0;
  for (const log of logs) {
    if (await enqueueEmailLog(log.id)) queued++;
  }
  return { processed: logs.length, queued };
}

/**
 * Adds a provider lead notification to the BullMQ email queue. The notification row is
 * claimed (status QUEUED) by processNotificationJobs before this is called.
 */
export async function enqueueProviderNotification(notificationId: string): Promise<boolean> {
  const queue = getEmailQueue();
  if (!queue) return false;
  try {
    await withTimeout(
      queue.add(
        'provider-notification',
        { kind: 'provider-notification', notificationId },
        { jobId: `notification-${notificationId}-${Date.now()}` },
      ),
      6_000,
    );
    return true;
  } catch (error) {
    console.error(
      'Unable to enqueue provider notification',
      notificationId,
      error instanceof Error ? error.message : 'unknown',
    );
    return false;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function appUrl(): string {
  return (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
}

async function deliverUserEmail(logId: string): Promise<{ status: string }> {
  const log = await db.emailLog.findUnique({
    where: { id: logId },
    include: { user: { select: { name: true } } },
  });
  if (!log) return { status: 'SKIPPED' };
  if (log.status === 'SENT') return { status: 'SKIPPED' };

  const config = smtpConfig();
  if (!config) {
    await db.emailLog.update({
      where: { id: log.id },
      data: {
        status: 'FAILED',
        attempts: { increment: 1 },
        lastError: 'SMTP is not configured',
      },
    });
    throw new Error('SMTP is not configured');
  }

  const name = log.user?.name?.trim() || log.to.split('@')[0];
  const base = appUrl();
  const accountUrl = `${base}/account`;
  const loginUrl = `${base}/login`;
  const dashboardUrl = `${base}/dashboard`;
  const payload = (log.payload ?? {}) as Record<string, unknown>;
  const payloadText = (key: string) => (typeof payload[key] === 'string' ? payload[key] : '');
  const providerNames = Array.isArray(payload.providers)
    ? payload.providers.filter((value): value is string => typeof value === 'string')
    : [];

  let subject: string;
  let text: string;
  let html: string;

  if (log.template === 'enquiry-received') {
    const service = payloadText('service') || 'Service request';
    const status = payloadText('status') || 'Registered';
    const customer = payloadText('customer');
    const city = payloadText('city');
    const summary = [
      customer ? `Customer: ${customer}` : '',
      `Service: ${service}`,
      city ? `City: ${city}` : '',
      `Status: ${status}`,
      providerNames.length ? `Assigned providers: ${providerNames.join(', ')}` : '',
    ].filter(Boolean);
    subject = log.subject || `New enquiry received: ${service}`;
    text = `Hi ${name},\n\nYour enquiry has been received by Prowider.\n\n${summary.join('\n')}\n\nView the live dashboard: ${dashboardUrl}\nYour account: ${accountUrl}\n`;
    html = `<p>Hi ${escapeHtml(name)},</p><p>Your enquiry has been received by Prowider.</p><ul>${summary
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join('')}</ul><p><a href="${escapeHtml(dashboardUrl)}">View the live dashboard</a> &middot; <a href="${escapeHtml(accountUrl)}">Your account</a></p>`;
  } else if (log.template === 'welcome') {
    subject = `Welcome to Prowider, ${name}!`;
    text = `Hi ${name},\n\nYour Prowider account has been created for ${log.to}.\n\nSign in: ${loginUrl}\nYour account and email delivery history: ${accountUrl}\n\nIf you did not create this account, you can ignore this email.\n`;
    html = `<p>Hi ${escapeHtml(name)},</p><p>Your Prowider account has been created for <strong>${escapeHtml(log.to)}</strong>.</p><p><a href="${escapeHtml(loginUrl)}">Sign in</a> &middot; <a href="${escapeHtml(accountUrl)}">View your account</a></p><p>If you did not create this account, you can ignore this email.</p>`;
  } else {
    subject = 'Prowider test email';
    text = `Hi ${name},\n\nThis is a test email from Prowider. BullMQ queued and delivered this message using your SMTP configuration.\n\nYour account: ${accountUrl}\n`;
    html = `<p>Hi ${escapeHtml(name)},</p><p>This is a test email from Prowider. BullMQ queued and delivered this message using your SMTP configuration.</p><p><a href="${escapeHtml(accountUrl)}">Open your account page</a></p>`;
  }

  try {
    await deliverMail(config, {
      to: log.to,
      subject,
      text,
      html,
      messageId: `<email-${log.id}@prowider.local>`,
    });
    await db.emailLog.update({
      where: { id: log.id },
      data: {
        status: 'SENT',
        attempts: { increment: 1 },
        lastError: null,
        sentAt: new Date(),
      },
    });
    return { status: 'SENT' };
  } catch (error) {
    await db.emailLog.update({
      where: { id: log.id },
      data: {
        status: 'FAILED',
        attempts: { increment: 1 },
        lastError: error instanceof Error ? error.message.slice(0, 500) : 'Delivery failed',
        sentAt: null,
      },
    });
    throw error;
  }
}

async function recordProviderFailure(
  notificationId: string,
  message: string,
  finalAttempt: boolean,
): Promise<void> {
  await db.notification.update({
    where: { id: notificationId },
    data: {
      // Keep the row claimed as QUEUED while BullMQ still has retry attempts left.
      // Otherwise the 60-second poller could enqueue a second job for the same
      // notification and the provider could receive duplicate emails.
      status: finalAttempt ? 'FAILED' : 'QUEUED',
      attempts: { increment: 1 },
      lastError: message.slice(0, 500),
      ...(finalAttempt ? { queuedAt: null } : {}),
    },
  });
}

async function deliverProviderNotification(
  notificationId: string,
  finalAttempt: boolean,
): Promise<{ status: string }> {
  const current = await db.notification.findUnique({
    where: { id: notificationId },
    include: {
      assignment: {
        include: {
          enquiry: { include: { service: true } },
        },
      },
    },
  });
  if (!current) return { status: 'SKIPPED' };
  if (current.status === 'SENT' || current.assignment.enquiry.status !== 'Registered') {
    if (current.status === 'QUEUED') {
      await db.notification.update({
        where: { id: current.id },
        data: { status: 'PENDING', queuedAt: null },
      });
    }
    return { status: 'SKIPPED' };
  }
  if (current.attempts >= 5) {
    // A duplicate/leftover job after the five-attempt limit must not reset the row.
    if (current.status !== 'FAILED') {
      await db.notification.update({
        where: { id: current.id },
        data: { status: 'FAILED', queuedAt: null },
      });
    }
    return { status: 'SKIPPED' };
  }

  const config = smtpConfig();
  if (!config) {
    const message = 'SMTP configuration is missing';
    await recordProviderFailure(current.id, message, finalAttempt);
    throw new Error(message);
  }

  const { assignment } = current;
  const enquiry = assignment.enquiry;
  // Recipient priority: the registered user linked to this provider, then the
  // optional PROVIDER_EMAILS environment fallback.
  const linkedUser = await db.user.findFirst({
    where: { providerId: assignment.providerId },
    select: { email: true },
  });
  const fallbackAddress = providerAddresses()?.[String(assignment.providerId)];
  const to = linkedUser?.email ?? fallbackAddress;
  if (!to) {
    // No recipient exists yet. This is not a transient delivery failure, so do not
    // waste five BullMQ retries; record it as failed until the provider mapping exists.
    await db.notification.update({
      where: { id: current.id },
      data: {
        status: 'FAILED',
        attempts: 5,
        lastError: `No registered user or PROVIDER_EMAILS address is linked to Provider ${assignment.providerId}`,
        queuedAt: null,
      },
    });
    return { status: 'FAILED' };
  }
  try {
    await deliverMail(config, {
      to,
      subject: `New ${enquiry.service.name} enquiry`,
      text: `${enquiry.customer}\n${enquiry.mobile}\n${enquiry.city}\n${enquiry.description}`,
      messageId: `<${current.id}@prowider.local>`,
    });
    await db.notification.update({
      where: { id: current.id },
      data: {
        status: 'SENT',
        attempts: { increment: 1 },
        lastError: null,
        queuedAt: null,
      },
    });
    return { status: 'SENT' };
  } catch (error) {
    await recordProviderFailure(
      current.id,
      error instanceof Error ? error.message : 'Delivery failed',
      finalAttempt,
    );
    throw error;
  }
}

export async function processEmailJob(job: Job<EmailJobData>): Promise<{ status: string }> {
  if (job.data.kind === 'provider-notification') {
    const maxAttempts = typeof job.opts.attempts === 'number' ? job.opts.attempts : JOB_OPTIONS.attempts;
    const finalAttempt = job.attemptsMade + 1 >= maxAttempts;
    return deliverProviderNotification(job.data.notificationId, finalAttempt);
  }
  return deliverUserEmail(job.data.logId);
}

export function startEmailWorker(): Worker<EmailJobData> | null {
  if (!isEmailQueueConfigured()) return null;
  if (emailWorker) return emailWorker;
  const connection = connectionOptions();
  if (!connection) return null;
  emailWorker = new Worker<EmailJobData>(EMAIL_QUEUE_NAME, processEmailJob, {
    connection,
    concurrency: 2,
  });
  emailWorker.on('error', (error) => {
    console.error('Email worker error', error instanceof Error ? error.message : 'unknown');
  });
  emailWorker.on('failed', (job, error) => {
    console.error('Email job failed', job?.id ?? 'unknown', error.message.slice(0, 200));
  });
  emailWorker.on('completed', (job) => {
    console.log('Email job completed', job.id);
  });
  console.log('BullMQ email worker started');
  return emailWorker;
}

export async function closeEmailQueue(): Promise<void> {
  if (emailWorker) {
    await emailWorker.close();
    emailWorker = null;
  }
  if (emailQueue) {
    await emailQueue.close();
    emailQueue = null;
  }
}
