import { recordAuditLog } from "@/lib/audit";
import { syncStockToRedis } from "@/lib/inventory";
import { prisma } from "@/lib/prisma";
import { invalidateProductCache } from "@/lib/productCache";
import authSeller from "@/middlewares/authSeller";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

// Toggle Stock / availability of a Product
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
        const { productId, stockQuantity } = body;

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

        let nextStockQuantity = product.stockQuantity;
        let nextInStock;

        if (stockQuantity !== undefined && stockQuantity !== null) {
            const parsedQty = Number(stockQuantity);
            if (!Number.isInteger(parsedQty) || parsedQty < 0) {
                return NextResponse.json(
                    { error: "stockQuantity must be a non-negative integer" },
                    { status: 400 }
                );
            }
            nextStockQuantity = parsedQty;
            nextInStock = parsedQty > 0;
        } else {
            nextInStock = !product.inStock;
            if (nextInStock && nextStockQuantity <= 0) {
                return NextResponse.json(
                    { error: "Cannot mark product in stock while stock quantity is 0" },
                    { status: 400 }
                );
            }
        }

        const updatedProduct = await prisma.product.update({
            where: { id: productId },
            data: {
                inStock: nextInStock,
                stockQuantity: nextStockQuantity,
            },
        });

        await syncStockToRedis(productId, updatedProduct.stockQuantity);
        await invalidateProductCache();

        await recordAuditLog({
            actorId: userId,
            actorRole: "seller",
            action: "PRODUCT_STOCK_TOGGLED",
            resourceType: "Product",
            resourceId: productId,
            details: {
                storeId,
                previousInStock: product.inStock,
                newInStock: updatedProduct.inStock,
                previousStockQuantity: product.stockQuantity,
                newStockQuantity: updatedProduct.stockQuantity,
            },
        });

        return NextResponse.json({
            product: updatedProduct,
            message: "Product stock updated successfully",
        });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
