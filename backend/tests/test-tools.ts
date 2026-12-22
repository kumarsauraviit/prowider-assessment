import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { monthKey } from '../src/services/allocation.js';

const base = process.env.TEST_API_URL;
if (!base) throw new Error('Use the isolated test runner');
const key = process.env.TEST_TOOLS_KEY ?? '';
const cookie = process.env.TEST_AUTH_COOKIE ?? '';
const authHeaders = { Cookie: cookie };
const post = async (path: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders, ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
};
const month = monthKey();

try {
  // Test-tool protection: a valid key without a signed-in user is rejected, and a
  // signed-in user without the shared key is rejected too.
  const anonymousWithKey = await fetch(base + '/api/test-tools/notifications', {
    headers: { 'x-test-tools-key': key },
  });
  assert.equal(anonymousWithKey.status, 401);
  const noKey = await post('/api/test-tools/retry-pending');
  assert.equal(noKey.status, 401);
  const wrongKey = await post('/api/test-tools/payments/simulate', { providerId: 'provider_4', outcome: 'success' }, { 'x-test-tools-key': 'wrong' });
  assert.equal(wrongKey.status, 401);
  const notificationsNoKey = await fetch(base + '/api/test-tools/notifications', { headers: authHeaders });
  assert.equal(notificationsNoKey.status, 401);

  // Invalid signature simulation is rejected without changing the provider.
  const beforeInvalid = await db.provider.findUniqueOrThrow({ where: { id: 4 } });
  const paymentsBefore = await db.payment.count();
  const invalid = await post('/api/test-tools/payments/simulate', { providerId: 'provider_4', outcome: 'invalid-signature' }, { 'x-test-tools-key': key });
  assert.equal(invalid.status, 200);
  assert.equal(invalid.body.success, false);
  assert.equal(invalid.body.rejected, true);
  assert.equal(invalid.body.expectedCode, 'INVALID_SIGNATURE');
  assert.equal(invalid.body.validation.code, 'INVALID_SIGNATURE');
  assert.equal(invalid.body.providerUnchanged, true);
  const afterInvalid = await db.provider.findUniqueOrThrow({ where: { id: 4 } });
  assert.equal(afterInvalid.subscriptionStatus, beforeInvalid.subscriptionStatus);
  assert.equal(await db.payment.count(), paymentsBefore);

  // Successful simulation activates the provider and resets quota + history.
  await db.provider.update({ where: { id: 4 }, data: { subscriptionStatus: 'INACTIVE', active: true } });
  await db.monthlyQuota.upsert({
    where: { providerId_month: { providerId: 4, month } },
    create: { providerId: 4, month, used: 4 },
    update: { used: 4 },
  });
  const success = await post('/api/test-tools/payments/simulate', { providerId: 'provider_4', outcome: 'success' }, { 'x-test-tools-key': key });
  assert.equal(success.status, 200);
  assert.equal(success.body.success, true);
  assert.equal(success.body.status, 'SUCCESS');
  assert.equal(success.body.subscriptionStatus, 'ACTIVE');
  assert.equal(success.body.used, 0);
  assert.equal(success.body.remaining, 10);
  assert.equal(success.body.eventCount, 1);
  assert.equal(success.body.alreadyProcessed, false);
  const simulatedPayment = await db.payment.findUniqueOrThrow({ where: { id: success.body.paymentRecordId } });
  assert.equal(simulatedPayment.status, 'SUCCESS');
  assert.equal(simulatedPayment.razorpayPaymentId, success.body.razorpayPaymentId);
  assert.equal(await db.paymentEvent.count({ where: { paymentId: simulatedPayment.id } }), 1);

  // Duplicate callback replay is idempotent and does not reset quota again.
  await db.monthlyQuota.update({
    where: { providerId_month: { providerId: 4, month } },
    data: { used: 6 },
  });
  const duplicate = await post('/api/test-tools/payments/duplicate', { providerId: 'provider_4' }, { 'x-test-tools-key': key });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicate.body.outcome, 'DUPLICATE');
  assert.equal(duplicate.body.alreadyProcessed, true);
  assert.equal(duplicate.body.eventCount, 1);
  assert.equal(duplicate.body.used, 6);
  assert.equal(duplicate.body.remaining, 4);
  assert.equal(await db.paymentEvent.count({ where: { paymentId: simulatedPayment.id } }), 1);

  // Failed payment simulation records history but never activates or resets quota.
  const beforeFailed = await db.provider.findUniqueOrThrow({ where: { id: 6 } });
  const quotaBefore = await db.monthlyQuota.findUnique({
    where: { providerId_month: { providerId: 6, month } },
  });
  const failed = await post('/api/test-tools/payments/simulate', { providerId: 'provider_6', outcome: 'failed' }, { 'x-test-tools-key': key });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.status, 'FAILED');
  assert.equal(failed.body.subscriptionStatus, beforeFailed.subscriptionStatus);
  assert.equal(failed.body.used, quotaBefore?.used ?? 0);
  assert.equal(failed.body.eventCount, 1);
  const failedRecord = await db.payment.findUniqueOrThrow({ where: { id: failed.body.paymentRecordId } });
  assert.equal(failedRecord.status, 'FAILED');
  assert.equal(failedRecord.razorpayPaymentId, null);
  const afterFailed = await db.provider.findUniqueOrThrow({ where: { id: 6 } });
  assert.equal(afterFailed.subscriptionStatus, beforeFailed.subscriptionStatus);
  assert.equal(afterFailed.remainingQuota, beforeFailed.remainingQuota);
  const duplicateFailed = await post('/api/test-tools/payments/duplicate', { providerId: 'provider_6' }, { 'x-test-tools-key': key });
  assert.equal(duplicateFailed.status, 200);
  assert.equal(duplicateFailed.body.outcome, 'DUPLICATE');
  assert.equal(duplicateFailed.body.eventCount, 1);

  // Notification failure is recorded, visible to test tools, and retry only requeues it.
  // Free quota after the simultaneous-lead tests so this fixture is guaranteed to allocate.
  await db.monthlyQuota.updateMany({ where: { month }, data: { used: 0 } });
  const lead = await post('/api/enquiries', {
    customer: 'Retry fixture', mobile: '9811111111', city: 'Test', serviceId: 1, description: 'Notification retry fixture',
  });
  assert.equal(lead.status, 201);
  const assignment = await db.assignment.findFirstOrThrow({ where: { enquiryId: lead.body.id } });
  const assignmentCount = await db.assignment.count({ where: { enquiryId: lead.body.id } });
  await db.notification.update({
    where: { assignmentId: assignment.id },
    data: { status: 'FAILED', attempts: 5, lastError: 'SMTP unavailable' },
  });
  const listed = await fetch(base + '/api/test-tools/notifications', { headers: { 'x-test-tools-key': key, ...authHeaders } });
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as any;
  assert.ok(listedBody.counts.FAILED >= 1);
  assert.ok(listedBody.items.some((n: any) => n.assignmentId === assignment.id && n.lastError === 'SMTP unavailable'));
  const retry = await post('/api/test-tools/notifications/retry', undefined, { 'x-test-tools-key': key });
  assert.equal(retry.status, 200);
  assert.ok(retry.body.reset >= 1);
  assert.equal(retry.body.configured, false);
  const requeued = await db.notification.findUniqueOrThrow({ where: { assignmentId: assignment.id } });
  assert.equal(requeued.status, 'PENDING');
  assert.equal(requeued.attempts, 0);
  assert.equal(requeued.lastError, null);
  assert.equal(await db.assignment.count({ where: { enquiryId: lead.body.id } }), assignmentCount);

  // Provider dashboard lead search / service filter / pagination endpoint.
  const leadList = await fetch(base + '/api/providers/1/leads?search=Retry%20fixture&service=1&page=1&limit=1', { headers: authHeaders }).then((r) => r.json()) as any;
  assert.equal(leadList.total, 1);
  assert.equal(leadList.items.length, 1);
  assert.equal(leadList.items[0].enquiry.customer, 'Retry fixture');
  const wrongService = await fetch(base + '/api/providers/1/leads?search=Retry%20fixture&service=2', { headers: authHeaders }).then((r) => r.json()) as any;
  assert.equal(wrongService.total, 0);

  console.log('Test tools protection, payment simulation, notification retry and lead filters passed.');
} finally {
  await db.$disconnect();
}
