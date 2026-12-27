import { apiError, apiHandleError, apiOk, ERROR_CODES } from "@/lib/apiResponse";
import { prisma } from "@/lib/prisma";
import { invalidateProductCache } from "@/lib/productCache";
import { formatZodError, ratingCreateSchema } from "@/lib/validationSchemas";
import { checkRateLimit, reviewLimiter } from "@/middlewares/rateLimit";
import { auth } from "@clerk/nextjs/server";

// Add new Rating (strict ownership, DELIVERED status, purchased product, and duplicate protection)
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }

        const limitRes = await checkRateLimit(reviewLimiter, userId);
        if (!limitRes.success) {
            return apiError(
                ERROR_CODES.RATE_LIMITED,
                "Too many review attempts. Please try again later.",
                429
            );
        }

        const body = await request.json().catch(() => null);
        const parsed = ratingCreateSchema.safeParse(body);
        if (!parsed.success) {
            return apiError(ERROR_CODES.VALIDATION_ERROR, formatZodError(parsed.error), 400);
        }

        // userId is derived exclusively from the authenticated Clerk session
        const { orderId, productId, rating, review } = parsed.data;
        const normalizedReview = typeof review === "string" ? review.trim() : "";

        const order = await prisma.order.findFirst({
            where: { id: orderId, userId },
            select: {
                id: true,
                userId: true,
                status: true,
                orderItems: {
                    where: { productId },
                    select: { productId: true },
                },
            },
        });

        if (!order) {
            return apiError(
                ERROR_CODES.FORBIDDEN,
                "You are not authorized to rate this order",
                403
            );
        }

        if (order.status !== "DELIVERED") {
            return apiError(
                ERROR_CODES.FORBIDDEN,
                "Only delivered orders can be rated",
                403
            );
        }

        if (!order.orderItems || order.orderItems.length === 0) {
            return apiError(
                ERROR_CODES.FORBIDDEN,
                "Product was not purchased in this order",
                403
            );
        }

        const existingRating = await prisma.rating.findFirst({
            where: { userId, productId, orderId },
            select: { id: true },
        });

        if (existingRating) {
            return apiError(
                ERROR_CODES.CONFLICT,
                "You have already rated this product for this order",
                409
            );
        }

        const createdRating = await prisma.rating.create({
            data: { userId, productId, rating, review: normalizedReview, orderId },
            include: { user: { select: { name: true, image: true } } },
        });

        await invalidateProductCache();

        return apiOk({ rating: createdRating, message: "Rating added successfully" }, 201);
    } catch (error) {
        if (error?.code === "P2002") {
            return apiError(
                ERROR_CODES.CONFLICT,
                "You have already rated this product for this order",
                409
            );
        }
        return apiHandleError(error, "Failed to submit rating");
    }
}

// Get all ratings for the authenticated user
export async function GET() {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }

        const ratings = await prisma.rating.findMany({
            where: { userId },
            orderBy: { createdAt: "desc" },
        });

        return apiOk({ ratings });
    } catch (error) {
        return apiHandleError(error, "Failed to fetch ratings");
    }
}
