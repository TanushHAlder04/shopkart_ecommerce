import { z } from "zod";
import { PRODUCT_CATEGORIES } from "@/lib/categories";
import { ALLOWED_SORT_OPTIONS, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE } from "@/lib/productValidation";

export const ORDER_STATUS_VALUES = [
    "ORDER_PLACED",
    "PROCESSING",
    "SHIPPED",
    "DELIVERED",
    "CANCELLED",
];

export const paginationQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce
        .number()
        .int()
        .min(1)
        .default(DEFAULT_PAGE_SIZE)
        .transform((val) => Math.min(val, MAX_PAGE_SIZE)),
});

export const productQuerySchema = paginationQuerySchema
    .extend({
        search: z.string().trim().max(200).optional().default(""),
        storeId: z.string().trim().min(1).optional(),
        category: z
            .string()
            .trim()
            .optional()
            .transform((val) => (!val || val.toLowerCase() === "all" ? undefined : val))
            .refine((val) => !val || PRODUCT_CATEGORIES.includes(val), {
                message: `Invalid category filter. Allowed: ${PRODUCT_CATEGORIES.join(", ")}`,
            }),
        minPrice: z.coerce.number().finite().min(0).optional(),
        maxPrice: z.coerce.number().finite().min(0).optional(),
        sort: z.enum(ALLOWED_SORT_OPTIONS).default("newest"),
    })
    .refine(
        (data) =>
            data.minPrice === undefined ||
            data.maxPrice === undefined ||
            data.minPrice <= data.maxPrice,
        { message: "minPrice cannot be greater than maxPrice" }
    );

export const productCreateSchema = z
    .object({
        name: z.string().trim().min(2, "Name must be at least 2 characters").max(160),
        description: z.string().trim().min(5, "Description must be at least 5 characters").max(5000),
        mrp: z.coerce.number().finite().positive("MRP must be a positive number"),
        price: z.coerce.number().finite().positive("Price must be a positive number"),
        category: z.enum(PRODUCT_CATEGORIES, {
            errorMap: () => ({
                message: `Invalid category. Allowed: ${PRODUCT_CATEGORIES.join(", ")}`,
            }),
        }),
        stockQuantity: z.coerce
            .number()
            .int("Stock quantity must be an integer")
            .min(0, "Stock quantity cannot be negative")
            .default(1),
    })
    .refine((data) => data.mrp >= data.price, {
        message: "MRP must be greater than or equal to price",
    });

export const productUpdateSchema = z
    .object({
        name: z.string().trim().min(2).max(160).optional(),
        description: z.string().trim().min(5).max(5000).optional(),
        mrp: z.coerce.number().finite().positive().optional(),
        price: z.coerce.number().finite().positive().optional(),
        category: z.enum(PRODUCT_CATEGORIES).optional(),
        stockQuantity: z.coerce.number().int().min(0).optional(),
        isPaused: z.boolean().optional(),
    })
    .refine(
        (data) => data.mrp === undefined || data.price === undefined || data.mrp >= data.price,
        { message: "MRP must be greater than or equal to price" }
    );

export const cartPayloadSchema = z.object({
    cart: z
        .record(
            z.string().trim().min(1, "Invalid product ID"),
            z.number().int("Quantity must be an integer").positive("Quantity must be positive").max(999)
        )
        .default({}),
});

export const addressCreateSchema = z.object({
    name: z.string().trim().min(1, "Name is required").max(120),
    email: z.string().trim().email("Valid email is required"),
    street: z.string().trim().min(1, "Street is required").max(250),
    city: z.string().trim().min(1, "City is required").max(120),
    state: z.string().trim().min(1, "State is required").max(120),
    zip: z.coerce.string().trim().min(1, "Zip code is required").max(30),
    country: z.string().trim().min(1, "Country is required").max(120),
    phone: z.string().trim().min(5, "Phone number is required").max(40),
});

export const addressUpdateSchema = addressCreateSchema
    .partial()
    .refine((data) => Object.keys(data).length > 0, {
        message: "At least one address field must be provided",
    });

export const couponValidateSchema = z.object({
    code: z.string().trim().min(1, "Coupon code is required").max(50),
});

export const couponCreateSchema = z.object({
    code: z.string().trim().min(2, "Coupon code must be at least 2 characters").max(50).transform((v) => v.toUpperCase()),
    description: z.string().trim().min(3, "Description is required").max(250),
    discount: z.coerce.number().finite().gt(0, "Discount must be greater than 0").max(100, "Discount cannot exceed 100%"),
    forNewUser: z.boolean().default(false),
    forMember: z.boolean().default(false),
    isPublic: z.boolean().default(false),
    expiresAt: z.coerce.date(),
});

export const checkoutItemSchema = z.object({
    id: z.string().trim().min(1, "Product ID is required"),
    quantity: z.coerce.number().int("Quantity must be an integer").positive("Quantity must be at least 1").max(999),
});

export const checkoutRequestSchema = z.object({
    addressId: z.string().trim().min(1, "Address is required"),
    paymentMethod: z.enum(["COD", "STRIPE"]),
    couponCode: z.string().trim().max(50).optional().nullable(),
    items: z.array(checkoutItemSchema).min(1, "Cart is empty"),
});

export const orderStatusUpdateSchema = z.object({
    orderId: z.string().trim().min(1, "orderId is required"),
    status: z.enum(ORDER_STATUS_VALUES),
    reason: z.string().trim().max(500).optional(),
});

export const orderCancelSchema = z.object({
    orderId: z.string().trim().min(1, "orderId is required"),
    reason: z.string().trim().min(2, "Please provide a cancellation reason").max(500).optional(),
});

export const ratingCreateSchema = z.object({
    orderId: z.string().trim().min(1, "orderId is required"),
    productId: z.string().trim().min(1, "productId is required"),
    rating: z.coerce.number().int("Rating must be a whole number").min(1, "Rating must be between 1 and 5").max(5, "Rating must be between 1 and 5"),
    review: z.preprocess(
        (val) => (val === null || val === undefined ? "" : typeof val === "string" ? val.trim() : val),
        z.string().max(2000, "Review is too long")
    ).default(""),
});

export function formatZodError(zodError) {
    const firstIssue = zodError?.issues?.[0];
    if (!firstIssue) return "Invalid request payload";
    const path = firstIssue.path?.length ? `${firstIssue.path.join(".")}: ` : "";
    return `${path}${firstIssue.message}`;
}
