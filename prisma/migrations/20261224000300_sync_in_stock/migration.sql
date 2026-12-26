CREATE OR REPLACE FUNCTION sync_product_in_stock() RETURNS trigger AS $$
BEGIN
  NEW."inStock" := NEW."stockQuantity" > 0;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS product_sync_in_stock ON "Product";
CREATE TRIGGER product_sync_in_stock
  BEFORE INSERT OR UPDATE ON "Product"
  FOR EACH ROW EXECUTE FUNCTION sync_product_in_stock();

UPDATE "Product" SET "inStock" = "stockQuantity" > 0;