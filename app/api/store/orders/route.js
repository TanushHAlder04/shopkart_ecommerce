import { apiError, apiHandleError, apiOk, ERROR_CODES } from "@/lib/apiResponse";
import { recordAuditLog } from "@/lib/audit";
import {
    cancelOrderWithSafeguards,
    canTransitionOrderStatus,
    getAllowedNextStatuses,
} from "@/lib/orderStateMachine";
import { prisma } from "@/lib/prisma";
import {
    formatZodError,
    orderStatusUpdateSchema,
    paginationQuerySchema,
} from "@/lib/validationSchemas";
import authSeller from "@/middlewares/authSeller";
import { auth } from "@clerk/nextjs/server";

// Update seller-order status enforcing the explicit order state machine
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return apiError(ERROR_CODES.FORBIDDEN, "Not authorized as seller", 403);
        }

        const body = await request.json().catch(() => null);
        const parsed = orderStatusUpdateSchema.safeParse(body);
        if (!parsed.success) {
            return apiError(ERROR_CODES.VALIDATION_ERROR, formatZodError(parsed.error), 400);
        }

        const { orderId, status, reason } = parsed.data;

        if (status === "CANCELLED") {
            const result = await cancelOrderWithSafeguards({
                orderId,
                actorId: userId,
                actorRole: "seller",
                storeId,
                reason: reason || "Cancelled by seller",
            });
            return apiOk({
                order: result.order,
                refund: result.refund,
                message: "Order cancelled and inventory restored",
            });
        }

        const order = await prisma.order.findFirst({
            where: { id: orderId, storeId },
            select: { id: true, status: true },
        });
        if (!order) {
            return apiError(ERROR_CODES.NOT_FOUND, "Order not found or not authorized", 404);
        }

        if (!canTransitionOrderStatus(order.status, status)) {
            const allowed = getAllowedNextStatuses(order.status);
            return apiError(
                ERROR_CODES.CONFLICT,
                `Invalid status transition from ${order.status} to ${status}. Allowed: ${allowed.join(", ") || "none"}`,
                409
            );
        }

        const updatedOrder = await prisma.order.update({
            where: { id: orderId },
            data: { status },
        });

        await recordAuditLog({
            actorId: userId,
            actorRole: "seller",
            action: "ORDER_STATUS_UPDATED",
            resourceType: "Order",
            resourceId: orderId,
            details: {
                storeId,
                previousStatus: order.status,
                newStatus: status,
            },
        });

        return apiOk({
            order: updatedOrder,
            message: "Order status updated",
        });
    } catch (error) {
        if (error?.status && error?.code) {
            return apiError(error.code, error.message, error.status);
        }
        return apiHandleError(error, "Failed to update order status");
    }
}

// Get paginated orders for a seller's store
export async function GET(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return apiError(ERROR_CODES.FORBIDDEN, "Not authorized as seller", 403);
        }

        const { searchParams } = new URL(request.url);
        const parsed = paginationQuerySchema.safeParse({
            page: searchParams.get("page") ?? undefined,
            limit: searchParams.get("limit") ?? undefined,
        });
        if (!parsed.success) {
            return apiError(ERROR_CODES.VALIDATION_ERROR, formatZodError(parsed.error), 400);
        }

        const { page, limit } = parsed.data;
        const skip = (page - 1) * limit;

        const where = { storeId };
        const [totalCount, orders] = await Promise.all([
            prisma.order.count({ where }),
            prisma.order.findMany({
                where,
                include: {
                    user: { select: { id: true, name: true, email: true, image: true } },
                    address: true,
                    orderItems: { include: { product: true } },
                },
                orderBy: { createdAt: "desc" },
                skip,
                take: limit,
            }),
        ]);

        const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit);

        return apiOk({
            orders,
            pagination: {
                totalCount,
                page,
                limit,
                totalPages,
                hasNextPage: page < totalPages,
                hasPrevPage: page > 1,
            },
        });
    } catch (error) {
        return apiHandleError(error, "Failed to fetch store orders");
    }
}
