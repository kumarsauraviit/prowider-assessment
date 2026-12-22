import assert from 'node:assert/strict';
import { db } from '../src/db.js';
const base = process.env.TEST_API_URL ?? 'http://127.0.0.1:5501';
try {
  const cookie = process.env.TEST_AUTH_COOKIE ?? '';
  const post = (path: string, body: unknown) => fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  // Subscription endpoints require a signed-in user.
  const anonymous = await fetch(base + '/api/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providerId: 'provider_1' }),
  });
  assert.equal(anonymous.status, 401);
  const providerBefore = await db.provider.findUniqueOrThrow({where:{id:1}});
  const response = await post('/api/subscribe',{providerId:'provider_1'});
  assert.equal(response.status,201);
  const result = await response.json() as {paymentId:string;status:string};
  assert.equal(result.status,'PENDING');
  const payment = await db.payment.findUniqueOrThrow({where:{id:result.paymentId}});
  assert.equal(payment.providerId,1);
  assert.equal(payment.amount,10000);
  assert.equal((await post('/api/subscribe',{providerId:'provider_999'})).status,404);
  assert.equal((await post('/api/subscribe',{providerId:'invalid'})).status,400);

  // Checkout verification input validation. None of these calls reach Razorpay.
  assert.equal((await post('/api/payment/verify',{})).status,400);
  assert.equal((await post('/api/payment/verify',{providerId:'provider_1'})).status,400);
  assert.equal((await post('/api/payment/verify',{
    providerId:'invalid', razorpay_order_id:'order_x', razorpay_payment_id:'pay_x',
    razorpay_signature:'a'.repeat(64),
  })).status,400);

  const suffix = Date.now();
  const fakeOrderId = 'order_testvalidation' + suffix;
  const fakePaymentId = 'pay_testvalidation' + suffix;
  const fakePayment = await db.payment.create({
    data: { providerId: 1, status: 'PENDING', amount: 10000, currency: 'INR', razorpayOrderId: fakeOrderId },
  });
  const verifyBody = {
    providerId: 'provider_1',
    razorpay_order_id: fakeOrderId,
    razorpay_payment_id: fakePaymentId,
    razorpay_signature: 'a'.repeat(64),
  };
  assert.equal((await post('/api/payment/verify',{...verifyBody, providerId:'provider_2'})).status,403);
  assert.equal((await post('/api/payment/verify',verifyBody)).status,400);
  assert.equal((await post('/api/payment/verify',{...verifyBody, razorpay_order_id:'order_unknown' + suffix})).status,404);
  const unchanged = await db.payment.findUniqueOrThrow({where:{id:fakePayment.id}});
  assert.equal(unchanged.status,'PENDING');
  assert.equal(unchanged.razorpayPaymentId,null);

  // The webhook route has been removed; verification is Checkout-only.
  assert.equal((await post('/api/webhook/payment-success',{paymentId:payment.id,status:'SUCCESS'})).status,404);

  const providerAfter = await db.provider.findUniqueOrThrow({where:{id:1}});
  assert.equal(providerAfter.subscriptionStatus,providerBefore.subscriptionStatus);
  assert.equal(providerAfter.remainingQuota,providerBefore.remainingQuota);
  console.log('Pending subscription and verification input checks passed.');
} finally { await db.$disconnect(); }
