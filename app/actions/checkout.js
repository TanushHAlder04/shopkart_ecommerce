"use server";

import { auth } from "@clerk/nextjs/server";
import { headers } from "next/headers";
import Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import {
    calculateOrderBreakdown,
    normalizeCartItems,
} from "@/lib/checkoutPricing";
import {
    reserveStockInRedis,
    restoreStockInRedis,
    syncStockToRedis,
} from "@/lib/inventory";
import { invalidateProductCache } from "@/lib/productCache";
import { checkoutRequestSchema, formatZodError } from "@/lib/validationSchemas";

export async function placeOrderAction(formData) {
    const redisReservations = [];

    const rollbackRedisReservations = async () => {
        for (const res of redisReservations) {
            await restoreStockInRedis(res.id, res.quantity);
        }
        redisReservations.length = 0;
    };

    try {
        const { userId, has } = await auth();
        if (!userId) {
            return { success: false, error: "Unauthorized" };
        }

        const hasPlusPlan = typeof has === "function" ? has({ plan: "plus" }) : false;

        const itemsJson = formData.get("items");
        const addressId = formData.get("addressId");
        const paymentMethod = formData.get("paymentMethod");
        const couponCode = formData.get("couponCode");

        let parsedItems;
        try {
            parsedItems = JSON.parse(itemsJson || "[]");
        } catch {
            return { success: false, error: "Invalid cart items payload" };
        }

        const validated = checkoutRequestSchema.safeParse({
            addressId,
            paymentMethod,
            couponCode: couponCode || undefined,
            items: parsedItems,
        });
        if (!validated.success) {
            return { success: false, error: formatZodError(validated.error) };
        }

        const { items, error: itemsError } = normalizeCartItems(validated.data.items);
        if (itemsError) {
            return { success: false, error: itemsError };
        }

        // Verify shipping address belongs to the authenticated buyer
        const address = await prisma.address.findFirst({
            where: { id: validated.data.addressId, userId },
            select: { id: true },
        });
        if (!address) {
            return { success: false, error: "Invalid shipping address" };
        }

        let coupon = null;
        if (validated.data.couponCode) {
            coupon = await prisma.coupon.findUnique({
                where: {
                    code: validated.data.couponCode.toUpperCase(),
                    expiresAt: { gt: new Date() },
                },
            });
            if (!coupon) {
                return { success: false, error: "Coupon not found or expired" };
            }
            if (coupon.forNewUser) {
                const userOrders = await prisma.order.count({ where: { userId } });
                if (userOrders > 0) {
                    return { success: false, error: "Coupon valid for new users only" };
                }
            }
            if (coupon.forMember && !hasPlusPlan) {
                return { success: false, error: "Coupon valid for plus members only" };
            }
        }

        // Pre-check product availability before reserving in Redis so paused/out-of-stock items are never reserved
        if (prisma.product?.findMany) {
            const precheckProducts = await prisma.product.findMany({
                where: { id: { in: items.map((i) => i.id) } },
                select: { id: true, name: true, isPaused: true, inStock: true, stockQuantity: true },
            });
            const byId = new Map(precheckProducts.map((p) => [p.id, p]));
            for (const item of items) {
                const p = byId.get(item.id);
                if (!p) {
                    return { success: false, error: `Product ${item.id} is not available` };
                }
                if (p.isPaused) {
                    return { success: false, error: `Product ${p.name} is currently paused by the seller` };
                }
                if (!p.inStock || p.stockQuantity < item.quantity) {
                    return {
                        success: false,
                        error: `Insufficient stock for ${p.name}. Only ${p.stockQuantity} left`,
                    };
                }
            }
        }

        // Step 1: Attempt atomic reservation in Redis (Lua script).
        // If Redis is unavailable or fails, fall back cleanly to PostgreSQL.
        for (const item of items) {
            const redisRes = await reserveStockInRedis(item.id, item.quantity);
            if (redisRes.reserved) {
                redisReservations.push(item);
            } else if (!redisRes.fallback && redisRes.reason === "insufficient_stock") {
                await rollbackRedisReservations();
                return {
                    success: false,
                    error: `Insufficient stock for product ${item.id}`,
                };
            }
        }

        // Step 2: Authoritative PostgreSQL transaction with SELECT FOR UPDATE
        const updatedStocks = [];
        let orderIds;
        let fullAmount;

        try {
            const txResult = await prisma.$transaction(async (tx) => {
                const ordersByStore = new Map();

                for (const item of items) {
                    const lockedProducts = await tx.$queryRaw`
                        SELECT "id", "name", "price", "inStock", "isPaused", "stockQuantity", "storeId"
                        FROM "Product"
                        WHERE "id" = ${item.id}
                        FOR UPDATE
                    `;
                    const product = lockedProducts[0];

                    if (!product) {
                        throw new Error(`Product ${item.id} is not available`);
                    }

                    if (product.isPaused) {
                        throw new Error(`Product ${product.name} is currently paused by the seller`);
                    }

                    if (!product.inStock || product.stockQuantity <= 0) {
                        throw new Error(`Product ${product.name} is out of stock`);
                    }

                    if (product.stockQuantity < item.quantity) {
                        throw new Error(
                            `Insufficient stock for ${product.name}. Only ${product.stockQuantity} left`
                        );
                    }

                    const remainingStock = product.stockQuantity - item.quantity;

                    await tx.product.update({
                        where: { id: item.id },
                        data: {
                            stockQuantity: remainingStock,
                            inStock: remainingStock > 0,
                        },
                    });

                    updatedStocks.push({ id: item.id, stockQuantity: remainingStock });

                    const storeId = product.storeId;
                    if (!ordersByStore.has(storeId)) {
                        ordersByStore.set(storeId, []);
                    }
                    // Always use authoritative DB price, never client-provided price
                    ordersByStore.get(storeId).push({
                        id: item.id,
                        quantity: item.quantity,
                        price: product.price,
                    });
                }

                const createdOrderIds = [];
                let totalAmount = 0;
                let isShippingFeeAdded = false;

                for (const [storeId, sellerItems] of ordersByStore.entries()) {
                    const breakdown = calculateOrderBreakdown({
                        items: sellerItems,
                        coupon,
                        isPlusMember: hasPlusPlan,
                        applyShippingFee: !isShippingFeeAdded,
                    });

                    if (!hasPlusPlan && !isShippingFeeAdded) {
                        isShippingFeeAdded = true;
                    }

                    totalAmount += breakdown.total;

                    const order = await tx.order.create({
                        data: {
                            userId,
                            storeId,
                            addressId: validated.data.addressId,
                            subtotal: breakdown.subtotal,
                            discountAmount: breakdown.discountAmount,
                            shippingFee: breakdown.shippingFee,
                            taxAmount: breakdown.taxAmount,
                            total: breakdown.total,
                            paymentMethod: validated.data.paymentMethod,
                            isCouponUsed: Boolean(coupon),
                            coupon: coupon || {},
                            orderItems: {
                                create: sellerItems.map((item) => ({
                                    productId: item.id,
                                    quantity: item.quantity,
                                    price: item.price,
                                })),
                            },
                        },
                    });
                    createdOrderIds.push(order.id);
                }

                return {
                    orderIds: createdOrderIds,
                    fullAmount: parseFloat(totalAmount.toFixed(2)),
                };
            });

            orderIds = txResult.orderIds;
            fullAmount = txResult.fullAmount;
        } catch (txError) {
            await rollbackRedisReservations();
            throw txError;
        }

        // Sync authoritative post-transaction stock counts to Redis & invalidate catalog cache
        await Promise.all([
            ...updatedStocks.map((s) => syncStockToRedis(s.id, s.stockQuantity)),
            invalidateProductCache(),
        ]);

        if (validated.data.paymentMethod === "STRIPE") {
            try {
                const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
                const reqHeaders = await headers();
                const origin = reqHeaders.get("origin") || "http://localhost:3000";

                const session = await stripe.checkout.sessions.create({
                    payment_method_types: ["card"],
                    line_items: [
                        {
                            price_data: {
                                currency: "usd",
                                product_data: {
                                    name: "ShopKart Order",
                                },
                                unit_amount: Math.round(fullAmount * 100),
                            },
                            quantity: 1,
                        },
                    ],
                    expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
                    mode: "payment",
                    payment_intent_data: {
                        transfer_group: `CHECKOUT_${orderIds[0]}`,
                    },
                    success_url: `${origin}/loading?nextUrl=orders&orderId=${encodeURIComponent(
                        orderIds.join(",")
                    )}`,
                    cancel_url: `${origin}/cart`,
                    metadata: {
                        orderId: orderIds.join(","),
                        userId,
                        appId: "ShopKart",
                    },
                });
                return { success: true, url: session.url };
            } catch (stripeError) {
                console.error("Stripe session creation failed in Server Action:", stripeError);
                // Atomically restore PostgreSQL stock and remove unpaid draft orders
                const restoredStocks = [];
                await prisma.$transaction(async (tx) => {
                    for (const item of items) {
                        const restored = await tx.product.update({
                            where: { id: item.id },
                            data: {
                                stockQuantity: { increment: item.quantity },
                                inStock: true,
                            },
                            select: { id: true, stockQuantity: true },
                        });
                        restoredStocks.push(restored);
                    }
                    await tx.order.deleteMany({
                        where: { id: { in: orderIds } },
                    });
                });

                await Promise.all([
                    ...restoredStocks.map((s) => syncStockToRedis(s.id, s.stockQuantity)),
                    invalidateProductCache(),
                ]);

                return { success: false, error: "Failed to initialize payment gateway." };
            }
        }

        // Clear cart for COD orders
        await prisma.user.update({
            where: { id: userId },
            data: { cart: {} },
        });

        return { success: true, message: "Order placed successfully!" };
    } catch (error) {
        console.error("placeOrderAction error:", error);
        return { success: false, error: error.message };
    }
}
