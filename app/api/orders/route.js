import { apiError, apiHandleError, apiOk, ERROR_CODES } from "@/lib/apiResponse";
import { PaymentMethod } from "@/lib/generated/prisma";
import { prisma } from "@/lib/prisma";
import { formatZodError, paginationQuerySchema } from "@/lib/validationSchemas";
import { auth } from "@clerk/nextjs/server";

// Get paginated orders for the authenticated customer
export async function GET(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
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

        const where = {
            userId,
            OR: [
                { paymentMethod: PaymentMethod.COD },
                { AND: [{ paymentMethod: PaymentMethod.STRIPE }, { isPaid: true }] },
                { status: "CANCELLED" },
            ],
        };

        const [totalCount, orders] = await Promise.all([
            prisma.order.count({ where }),
            prisma.order.findMany({
                where,
                include: {
                    orderItems: { include: { product: true } },
                    address: true,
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
        return apiHandleError(error, "Failed to fetch orders");
    }
}
