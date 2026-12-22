import Razorpay from "razorpay";
import { randomUUID } from "node:crypto";
import { db } from "../db.js";

export async function createTestOrder(providerId: number) {
  const provider = await db.provider.findUnique({
    where: { id: providerId },
    select: { id: true },
  });
  if (!provider) return { error: "PROVIDER_NOT_FOUND" as const };
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key?.startsWith("rzp_test_") || !secret)
    return { error: "TEST_KEYS_NOT_CONFIGURED" as const };
  const amount = 10000;
  const currency = "INR";
  const gateway = new Razorpay({ key_id: key, key_secret: secret });
  const order = await gateway.orders.create({
    amount,
    currency,
    receipt: randomUUID(),
    notes: { providerId: String(providerId), purpose: "provider_subscription" },
  });
  if (order.amount !== amount || order.currency !== currency) {
    throw new Error("Razorpay order amount or currency mismatch");
  }
  const payment = await db.payment.create({
    data: {
      providerId,
      amount,
      currency,
      status: "PENDING",
      razorpayOrderId: order.id,
    },
  });
  return {
    paymentId: payment.id,
    orderId: order.id,
    amount,
    currency,
    keyId: key,
    status: payment.status,
  };
}
