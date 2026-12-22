CREATE TABLE "AllocationRule" (
  "serviceId" INTEGER NOT NULL,
  "mandatoryProviderId" INTEGER NOT NULL,
  "secondMandatoryProviderId" INTEGER,
  "rotationPool" TEXT NOT NULL,
  "rotationIndex" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "AllocationRule_pkey" PRIMARY KEY ("serviceId"),
  CONSTRAINT "AllocationRule_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "AllocationRule" ("serviceId", "mandatoryProviderId", "secondMandatoryProviderId", "rotationPool", "rotationIndex")
SELECT v.id, v.mandatory, v.second, v.pool, COALESCE(c.position, 0)
FROM (VALUES (1, 1, NULL::integer, '234'), (2, 5, NULL::integer, '678'), (3, 1, 4, '235678')) v(id, mandatory, second, pool)
JOIN "Service" s ON s.id = v.id
LEFT JOIN "AllocationCursor" c ON c."serviceId" = v.id;
DROP TABLE "AllocationCursor";
