ALTER TABLE "Provider"
  ADD COLUMN "totalLeadsReceived" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "remainingQuota" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "quotaMonth" TEXT;

UPDATE "Provider" p SET
  "totalLeadsReceived" = (SELECT COUNT(*) FROM "Assignment" a WHERE a."providerId" = p.id),
  "quotaMonth" = to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM'),
  "remainingQuota" = p."monthlyLimit" - COALESCE((
    SELECT q.used FROM "MonthlyQuota" q
    WHERE q."providerId" = p.id AND q.month = to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM')
  ), 0);
