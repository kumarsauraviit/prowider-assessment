import { retryPendingAllocations } from '../services/retry-pending.js';

async function tick() {
  try { await retryPendingAllocations(); }
  catch (e) { console.error('Allocation worker failed', e instanceof Error ? e.name : 'unknown'); }
  setTimeout(tick, 60 * 1000);
}
void tick();
