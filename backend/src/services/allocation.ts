import { Prisma } from "@prisma/client";
import { db } from "../db.js";
import { publish } from "../realtime.js";

type Tx = Prisma.TransactionClient;
export const monthKey = () => new Date().toISOString().slice(0, 7);

export async function transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 15000,
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        (e.code === "P2034" ||
          (e.code === "P2010" &&
            ["40001", "40P01"].includes(String(e.meta?.code)))) &&
        attempt < 8
      ) {
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
}

// Both submission and retry call this function inside their transaction.
export async function allocate(tx: Tx, enquiryId: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Enquiry" WHERE id = ${enquiryId} FOR UPDATE`;
  if (!rows.length) throw new Error("Enquiry not found");
  const enquiry = await tx.enquiry.findUniqueOrThrow({
    where: { id: enquiryId },
  });
  if (enquiry.status !== "Pending") return enquiry;
  await tx.$queryRaw`SELECT "serviceId" FROM "AllocationRule" WHERE "serviceId" = ${enquiry.serviceId} FOR UPDATE`;
  const rule = await tx.allocationRule.findUniqueOrThrow({
    where: { serviceId: enquiry.serviceId },
  });
  const mandatory = [
    rule.mandatoryProviderId,
    ...(rule.secondMandatoryProviderId === null
      ? []
      : [rule.secondMandatoryProviderId]),
  ];
  const pool = [...rule.rotationPool].map(Number);
  const ids = [...mandatory, ...pool].sort((a, b) => a - b);
  if (
    !pool.length ||
    ids.some((id) => !Number.isInteger(id) || id < 1 || id > 8) ||
    new Set(ids).size !== ids.length ||
    rule.rotationIndex < 0 ||
    rule.rotationIndex >= pool.length ||
    mandatory.length >= 3
  )
    throw new Error("Invalid allocation rule");
  // Lock provider rows in a consistent order, including providers without a quota row yet.
  await tx.$queryRaw`SELECT id FROM "Provider" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const month = monthKey();
  const providers = await tx.provider.findMany({
    where: { id: { in: ids } },
    include: {
      services: { where: { serviceId: enquiry.serviceId } },
      quotas: { where: { month } },
    },
  });
  const eligible = new Set(
    providers
      .filter(
        (p) =>
          p.active &&
          p.services.length > 0 &&
          (p.quotas[0]?.used ?? 0) < Math.min(p.monthlyLimit, 10),
      )
      .map((p) => p.id),
  );
  const selected: number[] = [];
  for (
    let i = 0;
    i < pool.length && selected.length < 3 - mandatory.length;
    i++
  ) {
    const id = pool[(rule.rotationIndex + i) % pool.length];
    if (eligible.has(id)) selected.push(id);
  }
  const missing = mandatory.filter((id) => !eligible.has(id));
  if (missing.length || selected.length !== 3 - mandatory.length) {
    return tx.enquiry.update({
      where: { id: enquiryId },
      data: {
        reason: missing.length
          ? `Mandatory providers unavailable: ${missing.join(", ")}`
          : "Insufficient eligible rotation providers",
      },
    });
  }
  const assigned = [...mandatory, ...selected];
  for (const providerId of assigned) {
    const provider = providers.find((p) => p.id === providerId)!;
    const quota = await tx.monthlyQuota.upsert({
      where: { providerId_month: { providerId, month } },
      create: { providerId, month, used: 1 },
      update: { used: { increment: 1 } },
    });
    if (quota.used > Math.min(provider.monthlyLimit, 10))
      throw new Error("Quota exceeded");
    await tx.provider.update({
      where: { id: providerId },
      data: {
        totalLeadsReceived: { increment: 1 },
        remainingQuota: provider.monthlyLimit - quota.used,
        quotaMonth: month,
      },
    });
    await tx.assignment.create({
      data: { enquiryId, providerId, notification: { create: {} } },
    });
  }
  const last = selected[selected.length - 1];
  await tx.allocationRule.update({
    where: { serviceId: enquiry.serviceId },
    data: { rotationIndex: (pool.indexOf(last) + 1) % pool.length },
  });
  const result = await tx.enquiry.update({
    where: { id: enquiryId },
    data: { status: "Registered", reason: null },
  });
  await publish(tx, { type: "allocated", enquiryId, providerIds: assigned });
  return result;
}
