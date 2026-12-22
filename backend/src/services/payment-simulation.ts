import crypto from 'node:crypto';
import { db } from '../db.js';
import { monthKey } from './allocation.js';
import { applyPaymentResult } from './payment-results.js';
import { verifyCheckoutSignature } from './payment-verification.js';

export type SimulationOutcome = 'success' | 'failed' | 'invalid-signature';

type SimulatedCallbackResult =
  | {
      ok: true;
      paymentId: string;
      status: 'SUCCESS' | 'FAILED';
      alreadyProcessed: boolean;
      outcome: 'PROCESSED' | 'DUPLICATE' | 'ALREADY_PROCESSED';
    }
  | { ok: false; status: number; error: string; code: string };

function simulationSecret(): string | null {
  const secret = process.env.TEST_PAYMENT_SECRET;
  return secret && secret.trim() ? secret : null;
}

function sign(orderId: string, paymentId: string, secret: string) {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

function corrupt(signature: string) {
  const first = signature[0] === 'a' ? 'b' : 'a';
  return first + signature.slice(1);
}

async function snapshot(providerId: number) {
  const month = monthKey();
  const provider = await db.provider.findUniqueOrThrow({
    where: { id: providerId },
    include: { quotas: { where: { month } } },
  });
  const used = provider.quotas[0]?.used ?? 0;
  return {
    subscriptionStatus: provider.subscriptionStatus,
    monthlyLimit: provider.monthlyLimit,
    used,
    remaining: Math.max(0, provider.monthlyLimit - used),
  };
}

// Shared callback processor: validates the shared-secret signature before changing any state,
// then reuses the same transactional idempotent result handler as real Checkout verification.
async function processSimulatedCallback(input: {
  orderId: string;
  paymentId: string;
  signature: string;
  status: 'SUCCESS' | 'FAILED';
}): Promise<SimulatedCallbackResult> {
  const secret = simulationSecret();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: 'TEST_PAYMENT_SECRET is not configured.',
      code: 'NOT_CONFIGURED',
    };
  }
  if (!verifyCheckoutSignature(input.orderId, input.paymentId, input.signature, secret)) {
    return { ok: false, status: 400, error: 'Invalid payment signature.', code: 'INVALID_SIGNATURE' };
  }
  const payment = await db.payment.findUnique({ where: { razorpayOrderId: input.orderId } });
  if (!payment) {
    return { ok: false, status: 404, error: 'Payment order not found.', code: 'NOT_FOUND' };
  }
  const result = await applyPaymentResult({
    paymentId: payment.id,
    providerId: payment.providerId,
    eventId: input.paymentId,
    status: input.status,
    ...(input.status === 'SUCCESS' ? { razorpayPaymentId: input.paymentId } : {}),
  });
  if (result.outcome === 'NOT_FOUND') {
    return { ok: false, status: 404, error: 'Payment record not found.', code: 'NOT_FOUND' };
  }
  if (result.outcome === 'PROVIDER_MISMATCH') {
    return { ok: false, status: 403, error: 'Payment does not belong to this provider.', code: 'PROVIDER_MISMATCH' };
  }
  if (result.outcome === 'CONFLICT') {
    return { ok: false, status: 409, error: 'This payment event conflicts with an existing event.', code: 'PAYMENT_CONFLICT' };
  }
  return {
    ok: true,
    paymentId: payment.id,
    status: input.status,
    alreadyProcessed: result.outcome !== 'PROCESSED',
    outcome: result.outcome,
  };
}

export async function simulatePayment(providerId: number, outcome: SimulationOutcome) {
  const provider = await db.provider.findUnique({ where: { id: providerId }, select: { id: true } });
  if (!provider) return { status: 404, body: { error: 'Provider not found.' } };
  const secret = simulationSecret();
  if (!secret) {
    return { status: 503, body: { error: 'TEST_PAYMENT_SECRET is not configured on the server.' } };
  }

  const suffix = crypto.randomBytes(8).toString('hex');
  const orderId = `order_sim_${suffix}`;
  const paymentId = `pay_sim_${suffix}`;
  const signature = sign(orderId, paymentId, secret);

  if (outcome === 'invalid-signature') {
    const before = await snapshot(providerId);
    const rejected = await processSimulatedCallback({
      orderId,
      paymentId,
      signature: corrupt(signature),
      status: 'SUCCESS',
    });
    const after = await snapshot(providerId);
    return {
      status: 200,
      body: {
        success: false,
        outcome: 'invalid-signature',
        rejected: true,
        validation: rejected,
        expectedCode: 'INVALID_SIGNATURE',
        orderId,
        providerUnchanged:
          before.subscriptionStatus === after.subscriptionStatus &&
          before.used === after.used &&
          before.remaining === after.remaining,
        subscriptionStatus: after.subscriptionStatus,
        used: after.used,
        remaining: after.remaining,
      },
    };
  }

  const status = outcome === 'success' ? 'SUCCESS' : 'FAILED';
  const payment = await db.payment.create({
    data: {
      providerId,
      status: 'PENDING',
      amount: 10000,
      currency: 'INR',
      razorpayOrderId: orderId,
    },
  });
  const processed = await processSimulatedCallback({ orderId, paymentId, signature, status });
  if (!processed.ok) {
    return { status: processed.status, body: { error: processed.error, code: processed.code } };
  }
  const snapshotAfter = await snapshot(providerId);
  const eventCount = await db.paymentEvent.count({ where: { paymentId: payment.id } });
  return {
    status: 200,
    body: {
      success: true,
      simulated: true,
      outcome,
      paymentRecordId: payment.id,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      status,
      alreadyProcessed: processed.alreadyProcessed,
      eventCount,
      ...snapshotAfter,
    },
  };
}

export async function listPayments() {
  const items = await db.payment.findMany({
    orderBy: { createdAt: 'desc' },
    take: 25,
    include: {
      provider: { select: { id: true, name: true } },
      events: { orderBy: { createdAt: 'asc' }, select: { id: true, status: true, createdAt: true } },
    },
  });
  return {
    items: items.map((payment) => ({
      id: payment.id,
      providerId: payment.provider.id,
      providerName: payment.provider.name,
      status: payment.status,
      amount: payment.amount,
      currency: payment.currency,
      razorpayOrderId: payment.razorpayOrderId,
      razorpayPaymentId: payment.razorpayPaymentId,
      createdAt: payment.createdAt,
      updatedAt: payment.updatedAt,
      events: payment.events,
    })),
  };
}

export async function duplicateSimulatedPayment(providerId: number, paymentRecordId?: string) {
  const provider = await db.provider.findUnique({ where: { id: providerId }, select: { id: true } });
  if (!provider) return { status: 404, body: { error: 'Provider not found.' } };
  const secret = simulationSecret();
  if (!secret) {
    return { status: 503, body: { error: 'TEST_PAYMENT_SECRET is not configured on the server.' } };
  }
  const paymentSelect = {
    include: { events: { orderBy: { createdAt: 'desc' as const }, take: 1 } },
  };
  const payment = paymentRecordId
    ? await db.payment.findUnique({ where: { id: paymentRecordId }, ...paymentSelect })
    : await db.payment.findFirst({
        where: {
          providerId,
          razorpayOrderId: { startsWith: 'order_sim_' },
          status: { in: ['SUCCESS', 'FAILED'] },
          events: { some: {} },
        },
        orderBy: { createdAt: 'desc' },
        ...paymentSelect,
      });
  // A failed simulated callback has an event ID but no captured Razorpay payment ID,
  // so replay the original event ID from history.
  const callbackPaymentId = payment?.events[0]?.id;
  if (
    !payment ||
    payment.providerId !== providerId ||
    !payment.razorpayOrderId?.startsWith('order_sim_') ||
    !callbackPaymentId
  ) {
    return {
      status: 404,
      body: { error: 'No simulated payment found for this provider. Simulate a payment first.' },
    };
  }
  const signature = sign(payment.razorpayOrderId, callbackPaymentId, secret);
  const status = payment.status === 'FAILED' ? 'FAILED' : 'SUCCESS';
  const processed = await processSimulatedCallback({
    orderId: payment.razorpayOrderId,
    paymentId: callbackPaymentId,
    signature,
    status,
  });
  if (!processed.ok) {
    return { status: processed.status, body: { error: processed.error, code: processed.code } };
  }
  const eventCount = await db.paymentEvent.count({ where: { paymentId: payment.id } });
  const snapshotAfter = await snapshot(providerId);
  return {
    status: 200,
    body: {
      success: true,
      simulated: true,
      duplicate: true,
      outcome: processed.outcome,
      alreadyProcessed: processed.alreadyProcessed,
      paymentRecordId: payment.id,
      razorpayOrderId: payment.razorpayOrderId,
      razorpayPaymentId: callbackPaymentId,
      status,
      eventCount,
      ...snapshotAfter,
    },
  };
}
