import { recordAuditLog } from "@/lib/audit";
import { syncStockToRedis } from "@/lib/inventory";
import { prisma } from "@/lib/prisma";
import { invalidateProductCache } from "@/lib/productCache";
import authSeller from "@/middlewares/authSeller";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

// Pause/unpause a product (via `isPaused`) or update its integer `stockQuantity`.
// `inStock` is derived exclusively from `stockQuantity > 0` by the DB trigger.
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const storeId = await authSeller(userId);
        if (!storeId) {
            return NextResponse.json({ error: "Not authorized" }, { status: 401 });
        }

        const body = await request.json();
        const { productId, stockQuantity, isPaused } = body;

        if (!productId) {
            return NextResponse.json({ error: "Missing details: productId" }, { status: 400 });
        }

        // Verify ownership
        const product = await prisma.product.findFirst({
            where: { id: productId, storeId },
        });

        if (!product) {
            return NextResponse.json({ error: "no product found" }, { status: 404 });
        }

        const updateData = {};

        if (stockQuantity !== undefined && stockQuantity !== null) {
            const parsedQty = Number(stockQuantity);
            if (!Number.isInteger(parsedQty) || parsedQty < 0) {
                return NextResponse.json(
                    { error: "stockQuantity must be a non-negative integer" },
                    { status: 400 }
                );
            }
            updateData.stockQuantity = parsedQty;
            updateData.inStock = parsedQty > 0;
        }

        if (typeof isPaused === "boolean") {
            updateData.isPaused = isPaused;
        } else if (stockQuantity === undefined || stockQuantity === null) {
            // Default toggle action flips seller pause flag without touching inStock
            updateData.isPaused = !product.isPaused;
        }

        const updatedProduct = await prisma.product.update({
            where: { id: productId },
            data: updateData,
        });

        if (updateData.stockQuantity !== undefined) {
            await syncStockToRedis(productId, updatedProduct.stockQuantity);
        }
        await invalidateProductCache();

        await recordAuditLog({
            actorId: userId,
            actorRole: "seller",
            action: "PRODUCT_STOCK_TOGGLED",
            resourceType: "Product",
            resourceId: productId,
            details: {
                storeId,
                previousIsPaused: product.isPaused,
                newIsPaused: updatedProduct.isPaused,
                previousInStock: product.inStock,
                newInStock: updatedProduct.inStock,
                previousStockQuantity: product.stockQuantity,
                newStockQuantity: updatedProduct.stockQuantity,
            },
        });

        return NextResponse.json({
            product: updatedProduct,
            message:
                updateData.isPaused !== undefined
                    ? updatedProduct.isPaused
                        ? "Product paused successfully"
                        : updatedProduct.stockQuantity > 0
                            ? "Product unpaused and live"
                            : "Product unpaused (still out of stock until replenished)"
                    : "Product stock updated successfully",
        });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
