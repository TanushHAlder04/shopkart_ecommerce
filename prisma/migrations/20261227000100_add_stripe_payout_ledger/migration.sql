-- Stripe Connect Vendor Payout & Platform Commission Ledger Migration

ALTER TABLE "Order"
  ADD COLUMN IF NOT EXISTS "platformFee" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "vendorAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "transferId" TEXT,
  ADD COLUMN IF NOT EXISTS "transferStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "transferError" TEXT,
  ADD COLUMN IF NOT EXISTS "transferReversalId" TEXT;

CREATE INDEX IF NOT EXISTS "Order_transferStatus_idx" ON "Order"("transferStatus");
