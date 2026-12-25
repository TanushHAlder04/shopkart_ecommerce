import { apiError, apiHandleError, apiOk, ERROR_CODES } from "@/lib/apiResponse";
import { prisma } from "@/lib/prisma";
import { couponValidateSchema, formatZodError } from "@/lib/validationSchemas";
import { couponApplyLimiter, checkRateLimit } from "@/middlewares/rateLimit";
import { auth } from "@clerk/nextjs/server";

// Verify Coupon
export async function POST(request) {
    try {
        const { userId, has } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }

        const limitRes = await checkRateLimit(couponApplyLimiter, userId);
        if (!limitRes.success) {
            return apiError(
                ERROR_CODES.RATE_LIMITED,
                "Too many attempts. Please wait a few seconds.",
                429
            );
        }

        const body = await request.json().catch(() => null);
        const parsed = couponValidateSchema.safeParse(body);
        if (!parsed.success) {
            return apiError(ERROR_CODES.VALIDATION_ERROR, formatZodError(parsed.error), 400);
        }

        const code = parsed.data.code.toUpperCase();

        const coupon = await prisma.coupon.findUnique({
            where: {
                code,
                expiresAt: { gt: new Date() },
            },
        });

        if (!coupon) {
            return apiError(ERROR_CODES.NOT_FOUND, "Coupon not found or expired", 404);
        }

        if (coupon.forNewUser) {
            const userOrderCount = await prisma.order.count({ where: { userId } });
            if (userOrderCount > 0) {
                return apiError(
                    ERROR_CODES.FORBIDDEN,
                    "Coupon valid for new users only",
                    403
                );
            }
        }

        if (coupon.forMember) {
            const hasPlusPlan = typeof has === "function" ? has({ plan: "plus" }) : false;
            if (!hasPlusPlan) {
                return apiError(
                    ERROR_CODES.FORBIDDEN,
                    "Coupon valid for Plus members only",
                    403
                );
            }
        }

        return apiOk({ coupon });
    } catch (error) {
        return apiHandleError(error, "Failed to validate coupon");
    }
}
