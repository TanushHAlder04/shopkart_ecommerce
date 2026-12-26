-- Add separate seller-controlled isPaused flag so sync_product_in_stock
-- exclusively derives inStock from stockQuantity and never overrides seller pause state.

ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "isPaused" BOOLEAN NOT NULL DEFAULT false;

-- Ensure trigger exclusively derives inStock from stockQuantity and never touches isPaused
CREATE OR REPLACE FUNCTION sync_product_in_stock() RETURNS trigger AS $$
BEGIN
  NEW."inStock" := NEW."stockQuantity" > 0;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS product_sync_in_stock ON "Product";
CREATE TRIGGER product_sync_in_stock
  BEFORE INSERT OR UPDATE OF "stockQuantity", "inStock"
  ON "Product"
  FOR EACH ROW
  EXECUTE FUNCTION sync_product_in_stock();

-- Index for storefront availability filtering (inStock = true, isPaused = false, stockQuantity > 0)
CREATE INDEX IF NOT EXISTS "Product_inStock_isPaused_stockQuantity_idx"
  ON "Product"("inStock", "isPaused", "stockQuantity");
