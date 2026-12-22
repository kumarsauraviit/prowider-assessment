import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { monthKey } from '../src/services/allocation.js';
import { applyPaymentResult } from '../src/services/payment-results.js';

if (!process.env.TEST_API_URL) throw new Error('Run in the isolated test runner only');
try {
  const payment = await db.payment.create({ data: { providerId: 1 } });
  const input = { paymentId: payment.id, providerId: 1, eventId: 'test-success', status: 'SUCCESS' as const, razorpayPaymentId: 'pay_test_success' };
  assert.equal((await applyPaymentResult({ ...input, providerId: 2 })).outcome, 'PROVIDER_MISMATCH');
  const results = await Promise.all(Array.from({length:4},()=>applyPaymentResult(input)));
  assert.equal(results.filter(r=>r.outcome==='PROCESSED').length,1);
  const month = monthKey();
  await db.monthlyQuota.update({ where: { providerId_month: { providerId:1, month } }, data: { used:3 } });
  assert.equal((await applyPaymentResult(input)).outcome,'DUPLICATE');
  const quota = await db.monthlyQuota.findUniqueOrThrow({where:{providerId_month:{providerId:1,month}}});
  assert.equal(quota.used,3);
  assert.equal((await db.payment.findUniqueOrThrow({where:{id:payment.id}})).razorpayPaymentId,'pay_test_success');
  const failed = await db.payment.create({data:{providerId:1}});
  assert.equal((await applyPaymentResult({paymentId:failed.id,providerId:1,eventId:'test-failed',status:'FAILED'})).outcome,'PROCESSED');
  assert.equal((await db.monthlyQuota.findUniqueOrThrow({where:{providerId_month:{providerId:1,month}}})).used,3);
  assert.equal((await db.provider.findUniqueOrThrow({where:{id:1}})).subscriptionStatus,'ACTIVE');
  const totalBefore = (await db.provider.findUniqueOrThrow({where:{id:1}})).totalLeadsReceived;
  const reset = await fetch(process.env.TEST_API_URL + '/api/test-tools/providers/1/reset-quota', {
    method: 'POST',
    headers: {
      'x-test-tools-key': process.env.TEST_TOOLS_KEY ?? '',
      Cookie: process.env.TEST_AUTH_COOKIE ?? '',
    },
  });
  assert.equal(reset.status, 200);
  assert.equal((await db.monthlyQuota.findUniqueOrThrow({where:{providerId_month:{providerId:1,month}}})).used,0);
  assert.equal((await db.provider.findUniqueOrThrow({where:{id:1}})).totalLeadsReceived,totalBefore);
  console.log('Internal payment transitions, duplicate and concurrent processing checks passed.');
} finally { await db.$disconnect(); }
