import type { Prisma } from "@prisma/client";
import { db } from "../db.js";
import { providerAddresses } from "./email-config.js";

type ProviderClient = Prisma.TransactionClient | typeof db;

/**
 * Recipient resolution for provider lead emails:
 * 1. registered user linked to the provider,
 * 2. optional static PROVIDER_EMAILS fallback,
 * 3. registered email of the user who submitted the enquiry.
 * The submitter fallback guarantees a provider notification never fails just
 * because no provider-specific account is linked yet, and makes requeueing
 * previously failed notifications deliver to a real registered inbox.
 */
export async function resolveProviderRecipient(
  providerId: number,
  submitterEmail?: string | null,
  client: ProviderClient = db,
): Promise<string | null> {
  const linkedUser = await client.user.findFirst({
    where: { providerId },
    select: { email: true },
  });
  return (
    linkedUser?.email ??
    providerAddresses()?.[String(providerId)] ??
    submitterEmail?.trim() ??
    null
  );
}

export function buildProviderLeadEmail(
  enquiry: {
    customer: string;
    mobile: string;
    city: string;
    description: string;
    service: { name: string };
  },
  notificationId: string,
) {
  return {
    subject: `New ${enquiry.service.name} enquiry`,
    text: `${enquiry.customer}\n${enquiry.mobile}\n${enquiry.city}\n${enquiry.description}`,
    messageId: `<${notificationId}@prowider.local>`,
  };
}
