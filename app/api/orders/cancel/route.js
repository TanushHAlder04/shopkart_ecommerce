import { apiError, apiHandleError, apiOk, ERROR_CODES } from "@/lib/apiResponse";
import { cancelOrderWithSafeguards } from "@/lib/orderStateMachine";
import { formatZodError, orderCancelSchema } from "@/lib/validationSchemas";
import { auth } from "@clerk/nextjs/server";

// Customer order cancellation endpoint (allowed only while ORDER_PLACED)
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }

        const body = await request.json().catch(() => null);
        const parsed = orderCancelSchema.safeParse(body);
        if (!parsed.success) {
            return apiError(ERROR_CODES.VALIDATION_ERROR, formatZodError(parsed.error), 400);
        }

        const { orderId, reason } = parsed.data;
        const result = await cancelOrderWithSafeguards({
            orderId,
            actorId: userId,
            actorRole: "customer",
            reason: reason || "Cancelled by customer",
        });

        return apiOk({
            order: result.order,
            refund: result.refund,
            message: "Order cancelled successfully",
        });
    } catch (error) {
        if (error?.status && error?.code) {
            return apiError(error.code, error.message, error.status);
        }
        return apiHandleError(error, "Failed to cancel order");
    }
}
