CREATE TYPE "CompanyType" AS ENUM ('DOMESTIC', 'FOREIGN', 'BOTH');
CREATE TYPE "CompanyPriority" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

ALTER TABLE "companies"
ADD COLUMN "company_type" "CompanyType",
ADD COLUMN "priority" "CompanyPriority";

ALTER TABLE "parties"
ADD COLUMN "inquiry_blocked_until" TIMESTAMP(3),
ADD COLUMN "inquiry_count_since" TIMESTAMP(3),
ADD COLUMN "inquiry_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "orders" ADD COLUMN "delivered_at" TIMESTAMP(3);

UPDATE "orders" AS orders
SET "delivered_at" = COALESCE(
  (SELECT MAX("end_delivery_time") FROM "deliveries"
   WHERE "order_id" = orders."order_id" AND "status" = 'DELIVERED'),
  orders."updated_at"
)
WHERE orders."status" = 'DELIVERED';

CREATE INDEX "orders_party_id_delivered_at_idx" ON "orders"("party_id", "delivered_at");

WITH "purchase_cutoffs" AS (
  SELECT "party_id", MAX("delivered_at") AS "last_purchase"
  FROM "orders"
  WHERE "status" = 'DELIVERED'
  GROUP BY "party_id"
), "inquiry_counts" AS (
  SELECT inquiries."party_id", purchase_cutoffs."last_purchase", COUNT(*) AS "count"
  FROM "inquiries"
  LEFT JOIN "purchase_cutoffs" USING ("party_id")
  WHERE purchase_cutoffs."last_purchase" IS NULL
     OR inquiries."created_at" >= purchase_cutoffs."last_purchase"
  GROUP BY inquiries."party_id", purchase_cutoffs."last_purchase"
)
UPDATE "parties" AS parties
SET "inquiry_count" = inquiry_counts."count",
    "inquiry_count_since" = inquiry_counts."last_purchase"
FROM "inquiry_counts"
WHERE parties."party_id" = inquiry_counts."party_id" AND NOT parties."is_verified";
