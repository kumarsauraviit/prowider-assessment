import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyCheckoutSignature } from '../src/services/payment-verification.js';

const secret = 'test_secret_value';
const orderId = 'order_testvector123';
const paymentId = 'pay_testvector123';
const signature = crypto
  .createHmac('sha256', secret)
  .update(`${orderId}|${paymentId}`)
  .digest('hex');

assert.equal(verifyCheckoutSignature(orderId, paymentId, signature, secret), true);
assert.equal(verifyCheckoutSignature(orderId, paymentId, signature.toUpperCase(), secret), true);
assert.equal(verifyCheckoutSignature(orderId, paymentId, signature, secret + 'x'), false);
assert.equal(verifyCheckoutSignature(orderId + 'x', paymentId, signature, secret), false);
assert.equal(verifyCheckoutSignature(orderId, paymentId + 'x', signature, secret), false);
assert.equal(verifyCheckoutSignature(orderId, paymentId, signature.slice(0, 63), secret), false);
assert.equal(verifyCheckoutSignature(orderId, paymentId, 'z'.repeat(64), secret), false);
assert.equal(verifyCheckoutSignature(orderId, paymentId, '', secret), false);

console.log('Razorpay Checkout HMAC signature checks passed.');
