import { processNotificationJobs } from '../services/notifications.js';

async function tick() {
  try {
    const result = await processNotificationJobs();
    if (!result.configured) {
      console.error('Notification worker requires SMTP_USER, SMTP_PASS and PROVIDER_EMAILS.');
    }
  } catch (e) {
    console.error('Notification worker failed', e instanceof Error ? e.name : 'unknown');
  }
  setTimeout(tick, 60_000);
}
void tick();
