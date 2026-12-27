import { apiError, apiHandleError, apiOk, ERROR_CODES } from "@/lib/apiResponse";
import { prisma } from "@/lib/prisma";
import { cartPayloadSchema, formatZodError } from "@/lib/validationSchemas";
import { auth, clerkClient } from "@clerk/nextjs/server";

// Update User Cart with strict server-side validation
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiError(ERROR_CODES.UNAUTHORIZED, "Unauthorized", 401);
        }

        const body = await request.json().catch(() => null);
        const parsed = cartPayloadSchema.safeParse(body);
        if (!parsed.success) {
            return apiError(ERROR_CODES.VALIDATION_ERROR, formatZodError(parsed.error), 400);
        }

        const { cart } = parsed.data;
        const productIds = Object.keys(cart);

        // Validate every product exists, belongs to an active store, is inStock, and has enough quantity
        if (productIds.length > 0) {
            const products = await prisma.product.findMany({
                where: { id: { in: productIds } },
                select: {
                    id: true,
                    name: true,
                    inStock: true,
                    isPaused: true,
                    stockQuantity: true,
                    store: { select: { isActive: true } },
                },
            });

            const byId = new Map(products.map((p) => [p.id, p]));

            for (const productId of productIds) {
                const qty = cart[productId];
                const product = byId.get(productId);

                if (!product) {
                    return apiError(
                        ERROR_CODES.VALIDATION_ERROR,
                        `Product ${productId} does not exist`,
                        400
                    );
                }
                if (!product.store?.isActive || product.isPaused || !product.inStock || product.stockQuantity <= 0) {
                    return apiError(
                        ERROR_CODES.CONFLICT,
                        `Product ${product.name} is currently unavailable`,
                        409
                    );
                }
                if (qty > product.stockQuantity) {
                    return apiError(
                        ERROR_CODES.CONFLICT,
                        `Only ${product.stockQuantity} unit(s) available for ${product.name}`,
                        409
                    );
                }
            }
        }

        // Ensure the Clerk user exists in PostgreSQL (handles delayed Inngest sync or freshly reset DBs)
        const existingUser = await prisma.user.findUnique({
            where: { id: userId },
            select: { id: true },
        });

        if (!existingUser) {
            const client = await clerkClient();
            const clerkUser = await client.users.getUser(userId);
            await prisma.user.upsert({
                where: { id: userId },
                update: { cart },
                create: {
                    id: userId,
                    email: clerkUser.emailAddresses?.[0]?.emailAddress || "",
                    name: `${clerkUser.firstName || ""} ${clerkUser.lastName || ""}`.trim() || "User",
                    image: clerkUser.imageUrl || "",
                    cart,
                },
            });
        } else {
            await prisma.user.update({
                where: { id: userId },
                data: { cart },
            });
        }

        return apiOk({ cart, message: "Cart updated" });
    } catch (error) {
        return apiHandleError(error, "Failed to update cart");
    }
}

// Get user Cart
export async function GET() {
    try {
        const { userId } = await auth();
        if (!userId) {
            return apiOk({ cart: {} });
        }

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { cart: true },
        });

        return apiOk({ cart: user?.cart || {} });
    } catch (error) {
        return apiHandleError(error, "Failed to fetch cart");
    }
}
