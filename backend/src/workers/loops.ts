import { retryPendingAllocations } from '../services/retry-pending.js';
import { processNotificationJobs } from '../services/notifications.js';
import { smtpConfig } from '../services/email-config.js';
import { flushPendingEmailLogs, startEmailWorker } from '../services/email-queue.js';

/**
 * Starts the pending-allocation retry loop. Used by the standalone worker and,
 * when RUN_WORKERS=true, by the API process on single-service hosts.
 */
export function startAllocationLoop(intervalMs = 60_000): () => void {
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await retryPendingAllocations();
    } catch (e) {
      console.error('Allocation worker failed', e instanceof Error ? e.name : 'unknown');
    }
    timer = setTimeout(() => { void tick(); }, intervalMs);
  };
  void tick();
  return () => { if (timer) clearTimeout(timer); };
}

/**
 * Starts the notification queue poller and the BullMQ email worker. Used by the standalone
 * notification worker and, when RUN_WORKERS=true, by the API process on single-service hosts.
 */
export function startNotificationLoop(intervalMs = 60_000): () => void {
  let timer: NodeJS.Timeout | undefined;
  let warnedMissingSmtp = false;
  startEmailWorker();
  const tick = async () => {
    try {
      const result = await processNotificationJobs();
      if (!result.configured && !warnedMissingSmtp) {
        console.error(
          'Provider lead emails paused: set PROVIDER_EMAILS (and SMTP_USER/SMTP_PASS) to enable them. User account emails still work.',
        );
        warnedMissingSmtp = true;
      }
      if (smtpConfig()) {
        await flushPendingEmailLogs();
      }
    } catch (e) {
      console.error('Notification worker failed', e instanceof Error ? e.name : 'unknown');
    }
    timer = setTimeout(() => { void tick(); }, intervalMs);
  };
  void tick();
  return () => { if (timer) clearTimeout(timer); };
}
