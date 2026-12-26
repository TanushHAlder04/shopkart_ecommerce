import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockStripeRefundCreate,
    mockRestoreStock,
    mockInvalidateCache,
    mockRecordAuditLog,
    mockPrisma,
} = vi.hoisted(() => ({
    mockStripeRefundCreate: vi.fn(),
    mockRestoreStock: vi.fn(),
    mockInvalidateCache: vi.fn(),
    mockRecordAuditLog: vi.fn(),
    mockPrisma: {
        user: { findUnique: vi.fn() },
        order: { update: vi.fn() },
        orderItem: { findMany: vi.fn() },
        product: { update: vi.fn() },
        $transaction: vi.fn(),
    },
}));

vi.mock("stripe", () => ({
    default: function () {
        return {
            refunds: {
                create: (...args) => mockStripeRefundCreate(...args),
            },
        };
    },
}));

vi.mock("@/lib/inventory", () => ({
    restoreStockInRedis: (...args) => mockRestoreStock(...args),
}));

vi.mock("@/lib/productCache", () => ({
    invalidateProductCache: (...args) => mockInvalidateCache(...args),
}));

vi.mock("@/lib/audit", () => ({
    recordAuditLog: (...args) => mockRecordAuditLog(...args),
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

import {
    productCreateSchema,
    productUpdateSchema,
    addressCreateSchema,
    addressUpdateSchema,
    couponValidateSchema,
    checkoutRequestSchema,
    productQuerySchema,
    formatZodError,
} from "@/lib/validationSchemas";
import { calculateOrderBreakdown } from "@/lib/checkoutPricing";
import { cancelOrderWithSafeguards, canCancelOrder } from "@/lib/orderStateMachine";
import { apiHandleError, extractApiError } from "@/lib/apiResponse";
import authSeller from "@/middlewares/authSeller";
import cartReducer, {
    addToCart,
    removeFromCart,
    deleteItemFromCart,
    clearCart,
} from "@/lib/features/cart/cartSlice";

describe("Comprehensive Zod Validation Schemas", () => {
    it("validates productCreateSchema and rejects invalid prices, MRP < price, bad stock", () => {
        expect(
            productCreateSchema.safeParse({
                name: "Mechanical Keyboard",
                description: "RGB backlit tactile mechanical keyboard.",
                mrp: 150,
                price: 120,
                category: "Electronics",
                stockQuantity: 10,
            }).success
        ).toBe(true);

        const mrpLess = productCreateSchema.safeParse({
            name: "Keyboard",
            description: "Good keyboard description.",
            mrp: 80,
            price: 100,
            category: "Electronics",
            stockQuantity: 5,
        });
        expect(mrpLess.success).toBe(false);
        expect(formatZodError(mrpLess.error)).toMatch(/MRP/i);

        expect(
            productCreateSchema.safeParse({
                name: "A",
                description: "short",
                mrp: -5,
                price: 0,
                category: "Invalid",
                stockQuantity: -1,
            }).success
        ).toBe(false);
    });

    it("validates productUpdateSchema partial updates and rejects inverted pricing", () => {
        expect(productUpdateSchema.safeParse({ price: 49.99 }).success).toBe(true);
        expect(productUpdateSchema.safeParse({ mrp: 20, price: 30 }).success).toBe(false);
        expect(productUpdateSchema.safeParse({ stockQuantity: 1.5 }).success).toBe(false);
    });

    it("validates addressCreateSchema and addressUpdateSchema", () => {
        const valid = addressCreateSchema.safeParse({
            name: "Jane Doe",
            email: "jane@example.com",
            street: "42 Oak Ave",
            city: "Austin",
            state: "TX",
            zip: 78701,
            country: "US",
            phone: "555-0199",
        });
        expect(valid.success).toBe(true);
        expect(valid.data.zip).toBe("78701");

        expect(addressCreateSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
        expect(addressUpdateSchema.safeParse({}).success).toBe(false);
        expect(addressUpdateSchema.safeParse({ city: "Dallas" }).success).toBe(true);
    });

    it("validates couponValidateSchema, checkoutRequestSchema, and productQuerySchema", () => {
        expect(couponValidateSchema.safeParse({ code: "SAVE10" }).success).toBe(true);
        expect(couponValidateSchema.safeParse({ code: "" }).success).toBe(false);

        expect(
            checkoutRequestSchema.safeParse({
                addressId: "addr_1",
                paymentMethod: "STRIPE",
                items: [{ id: "prod_1", quantity: 2 }],
            }).success
        ).toBe(true);
        expect(
            checkoutRequestSchema.safeParse({
                addressId: "addr_1",
                paymentMethod: "PAYPAL",
                items: [],
            }).success
        ).toBe(false);

        const q = productQuerySchema.parse({ category: "all", limit: "200", sort: "rating" });
        expect(q.category).toBeUndefined();
        expect(q.limit).toBe(50);
        expect(q.sort).toBe("rating");
        expect(productQuerySchema.safeParse({ minPrice: "100", maxPrice: "50" }).success).toBe(false);
    });
});

describe("Pricing Breakdown Edge Cases (Real Module)", () => {
    it("applies custom taxRate when provided and rounds cleanly", () => {
        const res = calculateOrderBreakdown({
            items: [{ price: 33.33, quantity: 3 }], // 99.99
            coupon: { discount: 10 }, // 10.00
            isPlusMember: false,
            applyShippingFee: true,
            taxRate: 0.08, // 8% on 89.99 = 7.20
        });
        expect(res.subtotal).toBe(99.99);
        expect(res.discountAmount).toBe(10);
        expect(res.shippingFee).toBe(5);
        expect(res.taxAmount).toBe(7.2);
        expect(res.total).toBe(102.19);
    });

    it("waives shipping on subsequent stores in multi-vendor checkout", () => {
        const store1 = calculateOrderBreakdown({
            items: [{ price: 50, quantity: 1 }],
            isPlusMember: false,
            applyShippingFee: true,
        });
        const store2 = calculateOrderBreakdown({
            items: [{ price: 30, quantity: 1 }],
            isPlusMember: false,
            applyShippingFee: false,
        });
        expect(store1.shippingFee).toBe(5);
        expect(store2.shippingFee).toBe(0);
    });
});

describe("Order Cancellation, Duplicate Guard & Stripe Refund Logic", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.STRIPE_SECRET_KEY = "sk_test_mock";
        mockRestoreStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("enforces admin role cancellation rules", () => {
        expect(canCancelOrder({ status: "PROCESSING" }, "admin").allowed).toBe(true);
        expect(canCancelOrder({ status: "DELIVERED" }, "admin").allowed).toBe(false);
        expect(canCancelOrder({ status: "CANCELLED" }, "admin").allowed).toBe(false);
    });

    it("issues idempotent Stripe refund when cancelling a paid STRIPE order", async () => {
        const txProductUpdate = vi.fn().mockResolvedValue({});
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    {
                        id: "ord_paid_1",
                        status: "PROCESSING",
                        userId: "user_1",
                        storeId: "store_1",
                        isPaid: true,
                        paymentMethod: "STRIPE",
                        paymentIntentId: "pi_12345",
                        inventoryRestored: false,
                        refundId: null,
                        total: 100,
                    },
                ]),
                orderItem: {
                    findMany: vi.fn().mockResolvedValue([{ productId: "prod_1", quantity: 1 }]),
                },
                product: { update: txProductUpdate },
                order: { update: vi.fn().mockResolvedValue({ id: "ord_paid_1", status: "CANCELLED" }) },
            };
            return cb(tx);
        });

        mockStripeRefundCreate.mockResolvedValue({ id: "re_123", status: "succeeded" });
        mockPrisma.order.update.mockResolvedValue({});

        const res = await cancelOrderWithSafeguards({
            orderId: "ord_paid_1",
            actorId: "seller_1",
            actorRole: "seller",
            storeId: "store_1",
            reason: "Out of stock",
        });

        expect(mockStripeRefundCreate).toHaveBeenCalledWith(
            {
                payment_intent: "pi_12345",
                reason: "requested_by_customer",
                metadata: { orderId: "ord_paid_1", appId: "ShopKart" },
            },
            { idempotencyKey: "refund_ord_paid_1" }
        );
        expect(res.refund).toEqual({ id: "re_123", status: "succeeded" });
        expect(mockPrisma.order.update).toHaveBeenCalledWith({
            where: { id: "ord_paid_1" },
            data: { refundId: "re_123", refundStatus: "succeeded" },
        });
    });

    it("keeps inventory restored even if Stripe refund fails", async () => {
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    {
                        id: "ord_ref_fail",
                        status: "ORDER_PLACED",
                        userId: "user_1",
                        storeId: "store_1",
                        isPaid: true,
                        paymentMethod: "STRIPE",
                        paymentIntentId: "pi_fail",
                        inventoryRestored: false,
                        refundId: null,
                        total: 50,
                    },
                ]),
                orderItem: { findMany: vi.fn().mockResolvedValue([{ productId: "p1", quantity: 1 }]) },
                product: { update: vi.fn().mockResolvedValue({}) },
                order: { update: vi.fn().mockResolvedValue({ id: "ord_ref_fail", status: "CANCELLED" }) },
            };
            return cb(tx);
        });

        mockStripeRefundCreate.mockRejectedValue(new Error("Stripe down"));
        mockPrisma.order.update.mockResolvedValue({});

        const res = await cancelOrderWithSafeguards({
            orderId: "ord_ref_fail",
            actorId: "user_1",
            actorRole: "customer",
        });

        expect(res.refund).toEqual({ id: null, status: "failed" });
        expect(mockRestoreStock).toHaveBeenCalledWith("p1", 1);
    });
});

describe("API Error Handling & authSeller Middleware", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("maps Prisma error codes to safe HTTP statuses without leaking details", async () => {
        const dup = await apiHandleError({ code: "P2002", message: "secret constraint" });
        expect(dup.status).toBe(409);

        const fk = await apiHandleError({ code: "P2003" });
        expect(fk.status).toBe(409);

        const missing = await apiHandleError({ code: "P2025" });
        expect(missing.status).toBe(404);

        const unknown = await apiHandleError(new Error("DB password leaked"));
        expect(unknown.status).toBe(500);
        const body = await unknown.json();
        expect(body.error.message).not.toContain("password");
    });

    it("extractApiError reads both standardized and legacy payloads", () => {
        expect(extractApiError({ response: { data: { error: { message: "New error" } } } })).toBe("New error");
        expect(extractApiError({ response: { data: { error: "Legacy error" } } })).toBe("Legacy error");
        expect(extractApiError(new Error("Fallback"))).toBe("Fallback");
    });

    it("authSeller checks !userId, null user, pending store, and approved store", async () => {
        expect(await authSeller(null)).toBe(false);

        mockPrisma.user.findUnique.mockResolvedValueOnce(null);
        expect(await authSeller("u_missing")).toBe(false);

        mockPrisma.user.findUnique.mockResolvedValueOnce({ store: { id: "s1", status: "pending" } });
        expect(await authSeller("u_pending")).toBe(false);

        mockPrisma.user.findUnique.mockResolvedValueOnce({ store: { id: "s1", status: "approved" } });
        expect(await authSeller("u_ok")).toBe("s1");
    });
});

describe("Redux Cart Slice Reducers", () => {
    it("handles add, duplicate increment, remove, delete, and clear", () => {
        let state = cartReducer(undefined, { type: "init" });
        state = cartReducer(state, addToCart({ productId: "p1" }));
        state = cartReducer(state, addToCart({ productId: "p1" }));
        state = cartReducer(state, addToCart({ productId: "p2" }));
        expect(state.cartItems).toEqual({ p1: 2, p2: 1 });
        expect(state.total).toBe(3);

        state = cartReducer(state, removeFromCart({ productId: "p2" }));
        expect(state.cartItems).toEqual({ p1: 2 });
        expect(state.total).toBe(2);

        state = cartReducer(state, deleteItemFromCart({ productId: "p1" }));
        expect(state.cartItems).toEqual({});
        expect(state.total).toBe(0);

        state = cartReducer(state, addToCart({ productId: "p3" }));
        state = cartReducer(state, clearCart());
        expect(state.cartItems).toEqual({});
        expect(state.total).toBe(0);
    });
});
