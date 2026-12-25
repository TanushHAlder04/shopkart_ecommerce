-- Product Catalog & Inventory Improvements Migration
-- 1. Add integer stockQuantity with non-negative CHECK constraint
ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "stockQuantity" INTEGER NOT NULL DEFAULT 0;

-- Backfill existing in-stock products with a starter quantity of 10 so active listings remain purchasable
UPDATE "Product"
SET "stockQuantity" = 10
WHERE "inStock" = true AND "stockQuantity" = 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Product_stockQuantity_non_negative'
  ) THEN
    ALTER TABLE "Product"
      ADD CONSTRAINT "Product_stockQuantity_non_negative"
      CHECK ("stockQuantity" >= 0);
  END IF;
END $$;

-- 2. Indexes for catalog filtering, sorting, and inventory queries
CREATE INDEX IF NOT EXISTS "Product_storeId_idx" ON "Product"("storeId");
CREATE INDEX IF NOT EXISTS "Product_category_idx" ON "Product"("category");
CREATE INDEX IF NOT EXISTS "Product_price_idx" ON "Product"("price");
CREATE INDEX IF NOT EXISTS "Product_createdAt_idx" ON "Product"("createdAt");
CREATE INDEX IF NOT EXISTS "Product_inStock_stockQuantity_idx" ON "Product"("inStock", "stockQuantity");
CREATE INDEX IF NOT EXISTS "Product_storeId_category_inStock_idx" ON "Product"("storeId", "category", "inStock");

-- 3. PostgreSQL Full-Text Search (fts) GIN index and automatic maintenance trigger
CREATE INDEX IF NOT EXISTS "Product_fts_idx" ON "Product" USING GIN ("fts");

CREATE OR REPLACE FUNCTION product_fts_trigger() RETURNS trigger AS $$
BEGIN
  NEW.fts :=
    setweight(to_tsvector('english', coalesce(NEW.name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.description, '')), 'B');
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS product_fts_update ON "Product";
CREATE TRIGGER product_fts_update
  BEFORE INSERT OR UPDATE OF name, description
  ON "Product"
  FOR EACH ROW
  EXECUTE FUNCTION product_fts_trigger();

-- Backfill fts column for existing products
UPDATE "Product"
SET "fts" =
  setweight(to_tsvector('english', coalesce("name", '')), 'A') ||
  setweight(to_tsvector('english', coalesce("description", '')), 'B');

-- 4. AuditLog table for seller, admin, and inventory actions
CREATE TABLE IF NOT EXISTS "AuditLog" (
  "id" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "actorRole" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "resourceType" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "details" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AuditLog_resourceType_resourceId_idx" ON "AuditLog"("resourceType", "resourceId");
CREATE INDEX IF NOT EXISTS "AuditLog_actorId_idx" ON "AuditLog"("actorId");
CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
