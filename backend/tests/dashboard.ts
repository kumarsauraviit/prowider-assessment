import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { db } from '../src/db.js';
import { allocate, monthKey, transaction } from '../src/services/allocation.js';
import { dashboard } from '../src/services/dashboard.js';

const rollback = new Error('rollback');
try {
  await transaction(async tx => {
    await tx.provider.updateMany({ data: { active: true } });
    const month = monthKey();
    for (let id = 1; id <= 8; id++) await tx.monthlyQuota.upsert({
      where: { providerId_month: { providerId: id, month } },
      create: { providerId: id, month, used: 0 }, update: { used: 0 },
    });
    const mobile = '99' + randomInt(100000000, 999999999);
    const ids: string[] = [];
    for (const serviceId of [1, 2, 3]) {
      const e = await tx.enquiry.create({ data: { customer: 'Dashboard fixture', mobile, city: 'Test', description: 'Fixture', serviceId } });
      const result = await allocate(tx, e.id);
      assert.equal(result.status, 'Registered'); ids.push(e.id);
    }
    await tx.provider.update({ where: { id: 1 }, data: { active: false } });
    const pending = await tx.enquiry.create({ data: { customer: 'Dashboard fixture', mobile: '98' + mobile, city: 'Test', description: 'Inactive', serviceId: 1 } });
    assert.equal((await allocate(tx, pending.id)).status, 'Pending');
    await tx.provider.update({ where: { id: 1 }, data: { active: true } });
    await tx.monthlyQuota.update({ where: { providerId_month: { providerId: 1, month } }, data: { used: 10 } });
    const exhausted = await tx.enquiry.create({ data: { customer: 'Dashboard fixture', mobile: '97' + mobile, city: 'Test', description: 'Quota', serviceId: 1 } });
    assert.equal((await allocate(tx, exhausted.id)).status, 'Pending');
    const list = await dashboard('/api/enquiries', new URLSearchParams({ search: mobile, limit: '10' }), tx) as { items: { id: string; assignments: unknown[] }[] };
    for (const id of ids) assert.equal(list.items.find(e => e.id === id)?.assignments.length, 3);
    const providers = await dashboard('/api/providers', new URLSearchParams({ quota: 'exhausted' }), tx) as { items: { id: number; remaining: number }[] };
    assert.equal(providers.items.find(p => p.id === 1)?.remaining, 0);
    const partial = await dashboard('/api/providers/2', new URLSearchParams(), tx) as { used: number; remaining: number };
    assert.ok(partial.used > 0 && partial.remaining > 0);
    const details = await dashboard('/api/enquiries/' + pending.id, new URLSearchParams(), tx) as { reason: string; assignments: unknown[] };
    assert.ok(details.reason); assert.equal(details.assignments.length, 0);
    throw rollback;
  });
} catch (e) {
  if (e !== rollback) throw e;
  console.log('Dashboard fixture checks passed; all changes rolled back.');
} finally { await db.$disconnect(); }
