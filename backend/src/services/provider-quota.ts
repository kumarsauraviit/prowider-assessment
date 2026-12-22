import { db } from "../db.js";
import { monthKey } from "./allocation.js";

type ProviderQuotaSnapshot = {
  subscriptionStatus: string;
  monthlyLimit: number;
  used: number;
  remaining: number;
};

/**
 * Reads a provider's subscription state and current-month quota in one query.
 * Shared by Razorpay verification and the protected payment simulator.
 */
export async function providerQuotaSnapshot(
  providerId: number,
): Promise<ProviderQuotaSnapshot | null> {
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
