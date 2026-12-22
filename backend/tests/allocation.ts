import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { db } from '../src/db.js';
import { allocate, transaction } from '../src/services/allocation.js';

const rollback = new Error('rollback test');
try {
  await transaction(async tx => {
    const enquiry = await tx.enquiry.create({ data: {
      customer: 'Rollback test', mobile: '99' + randomInt(100000000, 999999999), city: 'Test',
      serviceId: 1, description: 'Transaction test', status: 'Pending',
    } });
    await tx.provider.update({ where: { id: 1 }, data: { active: false } });
    const pending = await allocate(tx, enquiry.id);
    assert.equal(pending.status, 'Pending');
    assert.equal(await tx.assignment.count({ where: { enquiryId: enquiry.id } }), 0);
    await tx.provider.update({ where: { id: 1 }, data: { active: true } });
    const result = await allocate(tx, enquiry.id);
    assert.equal(result.status, 'Registered');
    assert.equal(await tx.assignment.count({ where: { enquiryId: enquiry.id } }), 3);
    await allocate(tx, enquiry.id);
    assert.equal(await tx.assignment.count({ where: { enquiryId: enquiry.id } }), 3);
    throw rollback;
  });
} catch (e) {
  if (e !== rollback) throw e;
  console.log('Pending, registration and repeat allocation checks passed; test data rolled back.');
} finally { await db.$disconnect(); }
