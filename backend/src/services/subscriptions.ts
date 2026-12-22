import { db } from '../db.js';

export async function initiateSubscription(providerId: number) {
  const provider = await db.provider.findUnique({ where: { id: providerId }, select: { id: true } });
  if (!provider) return null;
  const payment = await db.payment.create({
    data: { providerId, status: 'PENDING', amount: 10000, currency: 'INR' },
  });
  return { success: true, paymentId: payment.id, status: payment.status, amount: payment.amount, currency: payment.currency };
}
