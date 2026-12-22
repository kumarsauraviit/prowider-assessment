import crypto from "node:crypto";
import Razorpay from "razorpay";
import { db } from "../db.js";
import { monthKey } from "./allocation.js";
import { applyPaymentResult } from "./payment-results.js";

const ORDER_ID = /^order_[A-Za-z0-9]+$/;
const PAYMENT_ID = /^pay_[A-Za-z0-9]+$/;
const SIGNATURE = /^[a-f0-9]{64}$/i;

export type VerifyPaymentInput = {
  providerId: number;
  orderId: string;
  paymentId: string;
  signature: string;
};

type ProviderSnapshot = {
  subscriptionStatus: string;
  monthlyLimit: number;
  used: number;
  remaining: number;
};

export type VerifyPaymentResult =
  | {
      ok: true;
      status: 200;
      body: {
        success: true;
        paymentId: string;
        razorpayPaymentId: string;
        status: "SUCCESS";
        subscriptionStatus: string;
        monthlyLimit: number;
        used: number;
        remaining: number;
        alreadyProcessed: boolean;
      };
    }
  | {
      ok: false;
      status: number;
      error: string;
      code: string;
    };

/**
 * Razorpay Checkout signature verification:
 * HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (!SIGNATURE.test(signature)) return false;

  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest();
  const received = Buffer.from(signature, "hex");

  return received.length === expected.length && crypto.timingSafeEqual(expected, received);
}

async function providerSnapshot(providerId: number): Promise<ProviderSnapshot | null> {
  const month = monthKey();
  const provider = await db.provider.findUnique({
    where: { id: providerId },
    include: { quotas: { where: { month } } },
  });
  if (!provider) return null;

  const used = provider.quotas[0]?.used ?? 0;
  return {
    subscriptionStatus: provider.subscriptionStatus,
    monthlyLimit: provider.monthlyLimit,
    used,
    remaining: Math.max(0, provider.monthlyLimit - used),
  };
}

function gatewayErrorMessage(error: unknown) {
  if (!error || typeof error !== "object") return "Unknown error";
  const candidate = error as { message?: unknown; error?: { description?: unknown; code?: unknown } };
  const description = candidate.error?.description ?? candidate.error?.code ?? candidate.message;
  return typeof description === "string" ? description.slice(0, 200) : "Unknown error";
}

// Verifies a Razorpay Checkout success response before changing any database state.
// No webhooks are involved: the browser sends the signed Checkout response here.
export async function verifyCheckoutPayment(
  input: VerifyPaymentInput,
): Promise<VerifyPaymentResult> {
  if (
    !Number.isSafeInteger(input.providerId) ||
    input.providerId < 1 ||
    input.providerId > 2147483647 ||
    !ORDER_ID.test(input.orderId) ||
    !PAYMENT_ID.test(input.paymentId) ||
    !SIGNATURE.test(input.signature)
  ) {
    return {
      ok: false,
      status: 400,
      error: "Provide providerId, razorpay_order_id, razorpay_payment_id and razorpay_signature.",
      code: "INVALID_INPUT",
    };
  }

  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    console.error("[payment] Razorpay credentials are not configured.");
    return {
      ok: false,
      status: 503,
      error: "Razorpay credentials are not configured.",
      code: "NOT_CONFIGURED",
    };
  }

  const payment = await db.payment.findUnique({
    where: { razorpayOrderId: input.orderId },
  });
  if (!payment) {
    return {
      ok: false,
      status: 404,
      error: "Payment order not found.",
      code: "NOT_FOUND",
    };
  }
  if (payment.providerId !== input.providerId) {
    return {
      ok: false,
      status: 403,
      error: "Payment does not belong to this provider.",
      code: "PROVIDER_MISMATCH",
    };
  }
  if (
    payment.status === "SUCCESS" &&
    payment.razorpayPaymentId &&
    payment.razorpayPaymentId !== input.paymentId
  ) {
    return {
      ok: false,
      status: 409,
      error: "This payment order has already been completed with another payment.",
      code: "ALREADY_PAID",
    };
  }

  if (!verifyCheckoutSignature(input.orderId, input.paymentId, input.signature, keySecret)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid payment signature.",
      code: "INVALID_SIGNATURE",
    };
  }

  const gateway = new Razorpay({ key_id: keyId, key_secret: keySecret });
  let remote;
  try {
    remote = await gateway.payments.fetch(input.paymentId);
  } catch (error) {
    console.error("[payment] Razorpay payment lookup failed:", gatewayErrorMessage(error));
    return {
      ok: false,
      status: 502,
      error: "Unable to verify payment with Razorpay. Please try again.",
      code: "GATEWAY_ERROR",
    };
  }

  if (remote.id !== input.paymentId || remote.order_id !== input.orderId) {
    return {
      ok: false,
      status: 400,
      error: "Payment does not match the Razorpay order.",
      code: "ORDER_MISMATCH",
    };
  }
  if (remote.amount !== payment.amount || remote.currency !== payment.currency) {
    return {
      ok: false,
      status: 400,
      error: "Payment amount or currency does not match the order.",
      code: "AMOUNT_MISMATCH",
    };
  }
  if (remote.status !== "captured" || remote.captured !== true) {
    const notCaptured = remote.status === "authorized";
    console.warn("[payment] Razorpay payment is not captured:", {
      paymentId: input.paymentId,
      status: remote.status,
      captured: remote.captured,
    });
    return {
      ok: false,
      status: 409,
      error: notCaptured
        ? "Payment is authorized but not captured yet. Capture it in Razorpay and try again."
        : `Payment is ${remote.status}, not captured.`,
      code: notCaptured ? "PAYMENT_NOT_CAPTURED" : "PAYMENT_NOT_SUCCESSFUL",
    };
  }

  let result;
  try {
    result = await applyPaymentResult({
      paymentId: payment.id,
      providerId: payment.providerId,
      eventId: input.paymentId,
      razorpayPaymentId: input.paymentId,
      status: "SUCCESS",
    });
  } catch (error) {
    console.error(
      "[payment] Database update failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return {
      ok: false,
      status: 503,
      error: "Unable to update payment status. Please try again.",
      code: "DATABASE_ERROR",
    };
  }

  if (result.outcome === "NOT_FOUND") {
    return { ok: false, status: 404, error: "Payment record not found.", code: "NOT_FOUND" };
  }
  if (result.outcome === "PROVIDER_MISMATCH") {
    return {
      ok: false,
      status: 403,
      error: "Payment does not belong to this provider.",
      code: "PROVIDER_MISMATCH",
    };
  }
  if (result.outcome === "CONFLICT") {
    return {
      ok: false,
      status: 409,
      error: "This payment has already been recorded with a different result.",
      code: "PAYMENT_CONFLICT",
    };
  }
  if (result.outcome === "ALREADY_PROCESSED") {
    const current = await db.payment.findUnique({
      where: { id: payment.id },
      select: { status: true, razorpayPaymentId: true },
    });
    if (
      current?.status !== "SUCCESS" ||
      (current.razorpayPaymentId && current.razorpayPaymentId !== input.paymentId)
    ) {
      return {
        ok: false,
        status: 409,
        error: "Payment is not in a state that can be verified.",
        code: "PAYMENT_CONFLICT",
      };
    }
  }

  const snapshot = await providerSnapshot(payment.providerId);
  if (!snapshot) {
    return { ok: false, status: 404, error: "Provider not found.", code: "NOT_FOUND" };
  }

  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      paymentId: payment.id,
      razorpayPaymentId: input.paymentId,
      status: "SUCCESS",
      subscriptionStatus: snapshot.subscriptionStatus,
      monthlyLimit: snapshot.monthlyLimit,
      used: snapshot.used,
      remaining: snapshot.remaining,
      alreadyProcessed: result.outcome !== "PROCESSED",
    },
  };
}
