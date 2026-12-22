import { Prisma } from "@prisma/client";
import { db as defaultDb } from "../db.js";
import { monthKey } from "./allocation.js";

const paging = (q: URLSearchParams) => {
  const page = Number(q.get("page") ?? 1),
    limit = Number(q.get("limit") ?? 10);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new Error("Invalid pagination");
  return { page, limit, skip: (page - 1) * limit, take: limit };
};
const providerInclude = () => ({
  services: { include: { service: true } },
  quotas: { where: { month: monthKey() } },
});
const detailInclude = {
  service: true,
  assignments: { include: { provider: true, notification: true } },
} as const;
function positiveId(value: string | null) {
  if (value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
    throw new Error("Invalid ID");
  return n;
}
export async function dashboard(
  path: string,
  q: URLSearchParams,
  db: Prisma.TransactionClient = defaultDb,
): Promise<unknown | undefined> {
  const { page, limit, skip, take } = paging(q);
  const search = (q.get("search") ?? "").trim().slice(0, 200);
  const service = positiveId(q.get("service"));
  if (path === "/api/dashboard/stats") {
    const start = new Date(
      new Date().toISOString().slice(0, 7) + "-01T00:00:00.000Z",
    );
    const [total, registered, pending, thisMonth] = await Promise.all([
      db.enquiry.count(),
      db.$queryRaw<{ count: bigint }[]>`SELECT COUNT(*) AS count FROM (
          SELECT e.id FROM "Enquiry" e JOIN "Assignment" a ON a."enquiryId" = e.id
          WHERE e.status IN ('Registered', 'ALLOCATED') GROUP BY e.id HAVING COUNT(*) = 3
        ) valid`,
      db.enquiry.count({
        where: { status: { in: ["Pending", "PENDING_ALLOCATION"] } },
      }),
      db.enquiry.count({ where: { createdAt: { gte: start } } }),
    ]);
    return {
      total,
      registered: Number(registered[0].count),
      pending,
      thisMonth,
    };
  }
  if (path === "/api/providers") {
    const active = q.get("active"),
      quota = q.get("quota"),
      sort = q.get("sort") ?? "name";
    if (
      (active && !["true", "false"].includes(active)) ||
      (quota && !["available", "exhausted"].includes(quota)) ||
      !["name", "leads", "remaining"].includes(sort)
    )
      throw new Error("Invalid provider filters");
    const where: Prisma.ProviderWhereInput = {
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              ...(/^\d+$/.test(search) ? [{ id: Number(search) }] : []),
            ],
          }
        : {}),
      ...(service ? { services: { some: { serviceId: service } } } : {}),
      ...(active ? { active: active === "true" } : {}),
    };
    // The provider set is small. Read current-month quota rows in one query and derive the display values.
    const rows = await db.provider.findMany({
      where,
      include: providerInclude(),
    });
    let providers = rows.map((p) => {
      const used = p.quotas[0]?.used ?? 0;
      return {
        id: p.id,
        name: p.name,
        active: p.active,
        subscriptionStatus: p.subscriptionStatus,
        totalLeadsReceived: p.totalLeadsReceived,
        monthlyLimit: p.monthlyLimit,
        services: p.services.map((s) => s.service),
        used,
        remaining: Math.max(0, p.monthlyLimit - used),
        quotaMonth: p.quotas[0]?.month ?? null,
      };
    });
    if (quota)
      providers = providers.filter((p) =>
        quota === "exhausted" ? p.remaining === 0 : p.remaining > 0,
      );
    providers.sort((a, b) =>
      sort === "leads"
        ? b.used - a.used || a.id - b.id
        : sort === "remaining"
          ? a.remaining - b.remaining || a.id - b.id
          : a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
    return {
      items: providers.slice(skip, skip + take),
      total: providers.length,
      page,
      limit,
    };
  }
  const providerMatch = path.match(/^\/api\/providers\/(\d+)(\/leads)?$/);
  if (providerMatch) {
    const id = Number(providerMatch[1]);
    const provider = await db.provider.findUnique({
      where: { id },
      include: providerInclude(),
    });
    if (!provider) return null;
    if (!providerMatch[2])
      return {
        id,
        name: provider.name,
        active: provider.active,
        subscriptionStatus: provider.subscriptionStatus,
        monthlyLimit: provider.monthlyLimit,
        totalLeadsReceived: provider.totalLeadsReceived,
        used: provider.quotas[0]?.used ?? 0,
        remaining: Math.max(
          0,
          provider.monthlyLimit - (provider.quotas[0]?.used ?? 0),
        ),
        services: provider.services.map((s) => s.service),
      };
    // Lead-level search and service filter for the provider dashboard.
    const leadSearch = (q.get("search") ?? "").trim().slice(0, 200);
    const leadService = positiveId(q.get("service"));
    const enquiryFilter: Prisma.EnquiryWhereInput = {};
    if (leadService) enquiryFilter.serviceId = leadService;
    if (leadSearch) {
      enquiryFilter.OR = [
        "customer",
        "mobile",
        "city",
        "description",
        "id",
      ].map((key) => ({
        [key]: { contains: leadSearch, mode: "insensitive" as const },
      }));
    }
    const where: Prisma.AssignmentWhereInput = {
      providerId: id,
      ...(Object.keys(enquiryFilter).length ? { enquiry: enquiryFilter } : {}),
    };
    const [total, items] = await Promise.all([
      db.assignment.count({ where }),
      db.assignment.findMany({
        where,
        skip,
        take,
        orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
        include: { enquiry: { include: { service: true } } },
      }),
    ]);
    return { items, total, page, limit };
  }
  if (path === "/api/enquiries") {
    const status = q.get("status"),
      sort = q.get("sort") ?? "newest",
      city = q.get("city");
    if (
      (status && !["Registered", "Allocated", "Pending"].includes(status)) ||
      !["newest", "oldest"].includes(sort)
    )
      throw new Error("Invalid enquiry filters");
    const date = (key: string) => {
      const value = q.get(key);
      if (!value) return undefined;
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value))
      )
        throw new Error("Invalid date");
      return new Date(value + "T00:00:00Z");
    };
    const from = date("from"),
      to = date("to");
    if (from && to && from > to) throw new Error("Invalid date range");
    const where: Prisma.EnquiryWhereInput = {
      ...(search
        ? {
            OR: ["customer", "mobile", "id"].map((key) => ({
              [key]: { contains: search, mode: "insensitive" },
            })),
          }
        : {}),
      ...(service ? { serviceId: service } : {}),
      ...(city ? { city: { equals: city, mode: "insensitive" } } : {}),
      ...(status
        ? {
            status: {
              in:
                status === "Pending"
                  ? ["Pending", "PENDING_ALLOCATION"]
                  : ["Registered", "ALLOCATED"],
            },
          }
        : {}),
      ...(from || to
        ? {
            createdAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lt: new Date(to.getTime() + 86400000) } : {}),
            },
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      db.enquiry.count({ where }),
      db.enquiry.findMany({
        where,
        skip,
        take,
        orderBy: [
          { createdAt: sort === "newest" ? "desc" : "asc" },
          { id: "asc" },
        ],
        include: detailInclude,
      }),
    ]);
    return { items, total, page, limit };
  }
  const match = path.match(/^\/api\/enquiries\/([^/]+)$/);
  if (match)
    return db.enquiry.findUnique({
      where: { id: decodeURIComponent(match[1]) },
      include: detailInclude,
    });
  return undefined;
}
