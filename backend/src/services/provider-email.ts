import type { Prisma } from '@prisma/client';
import { db } from '../db.js';
import { providerAddresses } from './email-config.js';

type ProviderClient = Prisma.TransactionClient | typeof db;

/**
 * Recipient resolution for provider lead emails: the registered email of the user
 * linked to the provider comes first, followed by the optional PROVIDER_EMAILS fallback.
 */
export async function resolveProviderRecipient(
  providerId: number,
  client: ProviderClient = db,
): Promise<string | null> {
  const linkedUser = await client.user.findFirst({
    where: { providerId },
    select: { email: true },
  });
  return linkedUser?.email ?? providerAddresses()?.[String(providerId)] ?? null;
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
