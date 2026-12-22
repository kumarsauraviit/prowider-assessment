import { retryPendingAllocations } from '../services/retry-pending.js';
import { processNotificationJobs } from '../services/notifications.js';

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
 * Starts the notification delivery loop. Used by the standalone worker and,
 * when RUN_WORKERS=true, by the API process on single-service hosts.
 */
export function startNotificationLoop(intervalMs = 60_000): () => void {
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      const result = await processNotificationJobs();
      if (!result.configured) {
        console.error('Notification worker requires SMTP_USER, SMTP_PASS and PROVIDER_EMAILS.');
      }
    } catch (e) {
      console.error('Notification worker failed', e instanceof Error ? e.name : 'unknown');
    }
    timer = setTimeout(() => { void tick(); }, intervalMs);
  };
  void tick();
  return () => { if (timer) clearTimeout(timer); };
}
