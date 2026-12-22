import { transaction, monthKey } from "./allocation.js";
import { publish } from "../realtime.js";

type PaymentResult = {
  paymentId: string;
  providerId: number;
  eventId: string;
  status: "SUCCESS" | "FAILED";
  razorpayPaymentId?: string;
};

// Internal state transition. Call only from a verified payment integration.
export async function applyPaymentResult(input: PaymentResult) {
  return transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${input.paymentId} FOR UPDATE`;
    const payment = await tx.payment.findUnique({
      where: { id: input.paymentId },
    });
    if (!payment) return { outcome: "NOT_FOUND" as const };
    if (payment.providerId !== input.providerId)
      return { outcome: "PROVIDER_MISMATCH" as const };
    const event = await tx.paymentEvent.findUnique({
      where: { id: input.eventId },
    });
    if (event) {
      return {
        outcome:
          event.paymentId === payment.id && event.status === input.status
            ? ("DUPLICATE" as const)
            : ("CONFLICT" as const),
      };
    }
    if (
      payment.status === "SUCCESS" ||
      (payment.status === "FAILED" && input.status === "FAILED") ||
      (payment.status !== "PENDING" && payment.status !== "FAILED")
    ) {
      return { outcome: "ALREADY_PROCESSED" as const };
    }
    await tx.$queryRaw`SELECT id FROM "Provider" WHERE id = ${payment.providerId} FOR UPDATE`;
    await tx.paymentEvent.create({
      data: { id: input.eventId, paymentId: payment.id, status: input.status },
    });
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: input.status,
        ...(input.razorpayPaymentId
          ? { razorpayPaymentId: input.razorpayPaymentId }
          : {}),
      },
    });
    if (input.status === "SUCCESS") {
      const month = monthKey();
      await tx.monthlyQuota.upsert({
        where: { providerId_month: { providerId: payment.providerId, month } },
        create: { providerId: payment.providerId, month, used: 0 },
        update: { used: 0 },
      });
      await tx.provider.update({
        where: { id: payment.providerId },
        data: {
          subscriptionStatus: "ACTIVE",
          monthlyLimit: 10,
          remainingQuota: 10,
          quotaMonth: month,
        },
      });
      await publish(tx, {
        type: "provider-updated",
        providerId: payment.providerId,
      });
    }
    return { outcome: "PROCESSED" as const, status: input.status };
  });
}
