import { db } from "../db.js";
import { allocate, transaction } from "./allocation.js";

export async function retryPendingAllocations() {
  const pending = await db.enquiry.findMany({
    where: { status: "Pending" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const summary = {
    processed: 0,
    registered: 0,
    pending: 0,
    failed: 0,
    skipped: 0,
    failures: [] as { id: string; reason: string }[],
  };
  for (const { id } of pending) {
    try {
      const result = await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Enquiry" WHERE id = ${id} FOR UPDATE`;
        const current = await tx.enquiry.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!current || current.status !== "Pending") return null;
        return allocate(tx, id);
      });
      if (!result) {
        summary.skipped++;
        continue;
      }
      summary.processed++;
      if (result.status === "Registered") summary.registered++;
      else {
        summary.pending++;
        summary.failures.push({
          id,
          reason: result.reason ?? "Allocation unavailable",
        });
      }
    } catch {
      summary.processed++;
      summary.failed++;
      summary.failures.push({
        id,
        reason: "Allocation attempt failed; enquiry retained for retry.",
      });
    }
  }
  return summary;
}
