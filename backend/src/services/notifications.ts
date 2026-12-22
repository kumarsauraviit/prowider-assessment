import { db } from '../db.js';
import {
  createMailTransport,
  providerAddresses,
  smtpConfig,
  type SmtpConfig,
} from './email-config.js';
import {
  enqueueProviderNotification,
  isEmailQueueConfigured,
} from './email-queue.js';

export type NotificationJobResult = {
  configured: boolean;
  processed: number;
  sent: number;
  failed: number;
  skipped: number;
  queued: number;
};

/**
 * Enqueues pending/failed provider notification rows onto the BullMQ email queue.
 * A row is claimed atomically (status QUEUED + queuedAt) before enqueueing so
 * overlapping polls cannot enqueue the same notification twice. Stale QUEUED rows
 * (for example after a worker crash) are recovered after ten minutes.
 */
async function enqueuePendingNotifications(): Promise<NotificationJobResult> {
  const summary: NotificationJobResult = {
    configured: true,
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    queued: 0,
  };
  await db.notification.updateMany({
    where: { status: 'QUEUED', queuedAt: { lt: new Date(Date.now() - 10 * 60 * 1000) } },
    data: { status: 'PENDING', queuedAt: null },
  });
  const jobs = await db.notification.findMany({
    where: { status: { in: ['PENDING', 'FAILED'] }, attempts: { lt: 5 } },
    orderBy: { assignment: { receivedAt: 'asc' } },
    select: { id: true },
  });
  for (const job of jobs) {
    const claimed = await db.notification.updateMany({
      where: { id: job.id, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'QUEUED', queuedAt: new Date() },
    });
    if (claimed.count !== 1) {
      summary.skipped++;
      continue;
    }
    const queued = await enqueueProviderNotification(job.id);
    summary.processed++;
    if (queued) {
      summary.queued++;
    } else {
      await db.notification.updateMany({
        where: { id: job.id, status: 'QUEUED' },
        data: { status: 'PENDING', queuedAt: null },
      });
      summary.failed++;
    }
  }
  return summary;
}

// Fallback used when REDIS_URL is not configured (for example local development
// or isolated tests). Production deployments use BullMQ through the queue path.
async function processNotificationJobsDirect(
  config: SmtpConfig,
): Promise<NotificationJobResult> {
  const mail = createMailTransport(config);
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
    queued: 0,
  };
  try {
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
              const linkedUser = await tx.user.findFirst({
                where: { providerId: assignment.providerId },
                select: { email: true },
              });
              const to = linkedUser?.email ?? providerAddresses()?.[String(assignment.providerId)];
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
  } finally {
    mail.close();
  }
  return summary;
}

// Sends pending / retryable notification jobs. Assignments and quotas are never touched here,
// so a retry cannot create duplicate lead assignments. When REDIS_URL is configured the
// emails are queued as BullMQ jobs and delivered by the BullMQ email worker.
export async function processNotificationJobs(): Promise<NotificationJobResult> {
  const config = smtpConfig();
  if (!config) {
    return { configured: false, processed: 0, sent: 0, failed: 0, skipped: 0, queued: 0 };
  }
  if (isEmailQueueConfigured()) {
    return enqueuePendingNotifications();
  }
  return processNotificationJobsDirect(config);
}

// Requeues every failed notification, including jobs that already reached the five-attempt limit.
export async function resetFailedNotifications(): Promise<number> {
  const result = await db.notification.updateMany({
    where: { status: 'FAILED' },
    data: { status: 'PENDING', attempts: 0, lastError: null, queuedAt: null },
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
