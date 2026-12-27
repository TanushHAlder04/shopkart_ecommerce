import Stripe from "stripe";
import { recordAuditLog } from "@/lib/audit";
import { restoreStockInRedis } from "@/lib/inventory";
import { prisma } from "@/lib/prisma";
import { invalidateProductCache } from "@/lib/productCache";

/**
 * Explicit order lifecycle state machine.
 * - ORDER_PLACED -> PROCESSING | CANCELLED
 * - PROCESSING   -> SHIPPED | CANCELLED
 * - SHIPPED      -> DELIVERED
 * - DELIVERED    -> (terminal)
 * - CANCELLED    -> (terminal)
 */
export const ORDER_TRANSITIONS = {
    ORDER_PLACED: ["PROCESSING", "CANCELLED"],
    PROCESSING: ["SHIPPED", "CANCELLED"],
    SHIPPED: ["DELIVERED"],
    DELIVERED: [],
    CANCELLED: [],
};

export function getAllowedNextStatuses(currentStatus) {
    return ORDER_TRANSITIONS[currentStatus] || [];
}

export function canTransitionOrderStatus(currentStatus, nextStatus) {
    if (!currentStatus || !nextStatus) return false;
    return getAllowedNextStatuses(currentStatus).includes(nextStatus);
}

/**
 * Cancellation role policy:
 * - customer: can cancel only while ORDER_PLACED
 * - seller / admin: can cancel while ORDER_PLACED or PROCESSING
 * - Nobody can cancel SHIPPED, DELIVERED, or already CANCELLED orders
 */
export function canCancelOrder(order, actorRole) {
    if (!order) return { allowed: false, reason: "Order not found" };
    if (order.status === "CANCELLED") {
        return { allowed: false, reason: "Order is already cancelled" };
    }
    if (order.status === "SHIPPED" || order.status === "DELIVERED") {
        return {
            allowed: false,
            reason: `Order cannot be cancelled after it is ${order.status.toLowerCase()}`,
        };
    }

    if (actorRole === "customer" && order.status !== "ORDER_PLACED") {
        return {
            allowed: false,
            reason: "Customers can only cancel orders before processing begins",
        };
    }

    if (actorRole === "seller" || actorRole === "admin" || actorRole === "customer") {
        return { allowed: true };
    }

    return { allowed: false, reason: "Not authorized to cancel this order" };
}

/**
 * Cancels an order with strict state-machine validation, row-level locking,
 * idempotent inventory restoration, separate idempotent Stripe refund, and audit logging.
 */
export async function cancelOrderWithSafeguards({
    orderId,
    actorId,
    actorRole,
    reason = "Cancelled by user",
    storeId = null,
}) {
    const { updatedOrder, restoredItems, shouldRefund } = await prisma.$transaction(async (tx) => {
        // Lock the order row to prevent concurrent duplicate cancel / restore
        const lockedRows = await tx.$queryRaw`
            SELECT "id", "status", "userId", "storeId", "isPaid", "paymentMethod",
                   "paymentIntentId", "inventoryRestored", "refundId", "transferId",
                   "transferReversalId", "total"
            FROM "Order"
            WHERE "id" = ${orderId}
            FOR UPDATE
        `;
        const order = lockedRows[0];

        if (!order) {
            const err = new Error("Order not found");
            err.status = 404;
            err.code = "NOT_FOUND";
            throw err;
        }

        // Enforce ownership by actor role
        if (actorRole === "customer" && order.userId !== actorId) {
            const err = new Error("Order not found");
            err.status = 404;
            err.code = "NOT_FOUND";
            throw err;
        }
        if (actorRole === "seller" && order.storeId !== storeId) {
            const err = new Error("Order not found or not authorized");
            err.status = 404;
            err.code = "NOT_FOUND";
            throw err;
        }

        const cancelCheck = canCancelOrder(order, actorRole);
        if (!cancelCheck.allowed) {
            const err = new Error(cancelCheck.reason);
            err.status = 409;
            err.code = "CONFLICT";
            throw err;
        }

        const itemsToRestore = [];
        if (!order.inventoryRestored) {
            const orderItems = await tx.orderItem.findMany({
                where: { orderId },
            });

            for (const item of orderItems) {
                await tx.product.update({
                    where: { id: item.productId },
                    data: {
                        stockQuantity: { increment: item.quantity },
                        inStock: true,
                    },
                });
                itemsToRestore.push({
                    productId: item.productId,
                    quantity: item.quantity,
                });
            }
        }

        const saved = await tx.order.update({
            where: { id: orderId },
            data: {
                status: "CANCELLED",
                cancelledAt: new Date(),
                cancelledBy: actorId,
                cancellationReason: reason,
                inventoryRestored: true,
            },
        });

        const needsRefund =
            order.paymentMethod === "STRIPE" &&
            Boolean(order.isPaid) &&
            Boolean(order.paymentIntentId) &&
            !order.refundId;

        return {
            updatedOrder: saved,
            restoredItems: itemsToRestore,
            shouldRefund: needsRefund ? order : null,
        };
    });

    // Post-commit Redis stock restoration & catalog cache invalidation
    if (restoredItems.length > 0) {
        await Promise.all([
            ...restoredItems.map((item) => restoreStockInRedis(item.productId, item.quantity)),
            invalidateProductCache(),
        ]);
    }

    // Separate idempotent Stripe refund handling (never rolls back DB inventory restoration)
    let refundResult = null;
    if (shouldRefund && process.env.STRIPE_SECRET_KEY) {
        try {
            const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
            const refund = await stripe.refunds.create(
                {
                    payment_intent: shouldRefund.paymentIntentId,
                    reason: "requested_by_customer",
                    metadata: { orderId, appId: "ShopKart" },
                },
                {
                    idempotencyKey: `refund_${orderId}`,
                }
            );

            refundResult = { id: refund.id, status: refund.status };
            await prisma.order.update({
                where: { id: orderId },
                data: {
                    refundId: refund.id,
                    refundStatus: refund.status,
                },
            });

            // Reverse the vendor transfer idempotently if a Connect transfer was already created
            if (
                shouldRefund.transferId &&
                !shouldRefund.transferReversalId &&
                typeof stripe.transfers?.createReversal === "function"
            ) {
                try {
                    const reversal = await stripe.transfers.createReversal(
                        shouldRefund.transferId,
                        {},
                        { idempotencyKey: `reversal_${orderId}` }
                    );
                    await prisma.order.update({
                        where: { id: orderId },
                        data: {
                            transferReversalId: reversal.id,
                            transferStatus: "reversed",
                        },
                    });
                } catch (reversalErr) {
                    console.error(`Stripe transfer reversal failed for order ${orderId}:`, reversalErr?.message);
                }
            }
        } catch (refundError) {
            console.error(`Stripe refund failed for order ${orderId}:`, refundError);
            await prisma.order.update({
                where: { id: orderId },
                data: { refundStatus: "failed" },
            });
            refundResult = { id: null, status: "failed" };
        }
    }

    await recordAuditLog({
        actorId,
        actorRole,
        action: "ORDER_CANCELLED",
        resourceType: "Order",
        resourceId: orderId,
        details: {
            reason,
            restoredItems,
            refundStatus: refundResult?.status || (shouldRefund ? "pending_manual" : "not_applicable"),
        },
    });

    return {
        order: updatedOrder,
        restoredItems,
        refund: refundResult,
    };
}
