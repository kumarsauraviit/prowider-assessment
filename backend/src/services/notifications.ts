import nodemailer from 'nodemailer';
import { db } from '../db.js';

export type NotificationJobResult = {
  configured: boolean;
  processed: number;
  sent: number;
  failed: number;
  skipped: number;
};

type NotificationConfig = {
  user: string;
  pass: string;
  from: string;
  addresses: Record<string, string>;
  host: string;
  port: number;
};

export function notificationConfig(): NotificationConfig | null {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const rawAddresses = process.env.PROVIDER_EMAILS;
  if (!user || !pass || !rawAddresses) return null;
  let addresses: Record<string, string>;
  try {
    const parsed = JSON.parse(rawAddresses);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    addresses = Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return null;
  }
  const port = Number(process.env.SMTP_PORT ?? 587);
  return {
    user,
    pass,
    from: process.env.NOTIFICATION_FROM ?? user,
    addresses,
    host: process.env.SMTP_HOST ?? 'smtp.gmail.com',
    port: Number.isFinite(port) ? port : 587,
  };
}

// Sends pending / retryable notification jobs. Assignments and quotas are never touched here,
// so a retry cannot create duplicate lead assignments.
export async function processNotificationJobs(): Promise<NotificationJobResult> {
  const config = notificationConfig();
  if (!config) return { configured: false, processed: 0, sent: 0, failed: 0, skipped: 0 };
  const mail = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    auth: { user: config.user, pass: config.pass },
  });
  const jobs = await db.notification.findMany({
    where: { status: { in: ['PENDING', 'FAILED'] }, attempts: { lt: 5 } },
    orderBy: { assignment: { receivedAt: 'asc' } },
    select: { id: true },
  });
  const summary: NotificationJobResult = {
    configured: true,
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  };
  for (const job of jobs) {
    try {
      const outcome = await db.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Notification" WHERE id = ${job.id} FOR UPDATE SKIP LOCKED`;
          if (!locked.length) return 'SKIPPED' as const;
          const current = await tx.notification.findUniqueOrThrow({
            where: { id: job.id },
            include: {
              assignment: {
                include: { enquiry: { include: { service: true } } },
              },
            },
          });
          if (
            current.status === 'SENT' ||
            current.attempts >= 5 ||
            current.assignment.enquiry.status !== 'Registered'
          ) {
            return 'SKIPPED' as const;
          }
          const { assignment } = current;
          const e = assignment.enquiry;
          try {
            const to = config.addresses[String(assignment.providerId)];
            if (!to) throw new Error('Provider email not configured');
            await mail.sendMail({
              from: config.from,
              to,
              messageId: `<${current.id}@prowider.local>`,
              subject: `New ${e.service.name} enquiry`,
              text: `${e.customer}\n${e.mobile}\n${e.city}\n${e.description}`,
            });
            await tx.notification.update({
              where: { id: job.id },
              data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
            });
            return 'SENT' as const;
          } catch (error) {
            await tx.notification.update({
              where: { id: job.id },
              data: {
                status: 'FAILED',
                attempts: { increment: 1 },
                lastError: error instanceof Error ? error.message.slice(0, 500) : 'Delivery failed',
              },
            });
            return 'FAILED' as const;
          }
        },
        { timeout: 60000 },
      );
      summary.processed++;
      if (outcome === 'SENT') summary.sent++;
      else if (outcome === 'FAILED') summary.failed++;
      else summary.skipped++;
    } catch (e) {
      console.error('Notification job failed', job.id, e instanceof Error ? e.name : 'unknown');
      summary.processed++;
      summary.failed++;
    }
  }
  return summary;
}

// Requeues every failed notification, including jobs that already reached the five-attempt limit.
export async function resetFailedNotifications(): Promise<number> {
  const result = await db.notification.updateMany({
    where: { status: 'FAILED' },
    data: { status: 'PENDING', attempts: 0, lastError: null },
  });
  return result.count;
}

export async function listNotifications() {
  const [groups, items] = await Promise.all([
    db.notification.groupBy({ by: ['status'], _count: { _all: true } }),
    db.notification.findMany({
      orderBy: { assignment: { receivedAt: 'desc' } },
      take: 30,
      include: {
        assignment: {
          include: {
            provider: { select: { id: true, name: true } },
            enquiry: {
              select: {
                id: true,
                customer: true,
                mobile: true,
                city: true,
                service: { select: { name: true } },
              },
            },
          },
        },
      },
    }),
  ]);
  return {
    counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Record<string, number>,
    items: items.map((n) => ({
      id: n.id,
      assignmentId: n.assignmentId,
      status: n.status,
      attempts: n.attempts,
      lastError: n.lastError,
      providerId: n.assignment.provider.id,
      providerName: n.assignment.provider.name,
      enquiryId: n.assignment.enquiry.id,
      customer: n.assignment.enquiry.customer,
      mobile: n.assignment.enquiry.mobile,
      city: n.assignment.enquiry.city,
      service: n.assignment.enquiry.service.name,
      receivedAt: n.assignment.receivedAt,
    })),
  };
}
