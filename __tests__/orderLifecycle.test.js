import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockAuth,
    mockAuthSeller,
    mockRestoreStock,
    mockInvalidateCache,
    mockRecordAuditLog,
    mockPrisma,
} = vi.hoisted(() => ({
    mockAuth: vi.fn(),
    mockAuthSeller: vi.fn(),
    mockRestoreStock: vi.fn(),
    mockInvalidateCache: vi.fn(),
    mockRecordAuditLog: vi.fn(),
    mockPrisma: {
        user: { update: vi.fn(), findUnique: vi.fn() },
        product: { findMany: vi.fn(), update: vi.fn() },
        order: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
        orderItem: { findMany: vi.fn() },
        $transaction: vi.fn(),
    },
}));

vi.mock("@clerk/nextjs/server", () => ({
    auth: (...args) => mockAuth(...args),
}));

vi.mock("@/middlewares/authSeller", () => ({
    default: (...args) => mockAuthSeller(...args),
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
    calculateOrderBreakdown,
    normalizeCartItems,
} from "@/lib/checkoutPricing";
import {
    canCancelOrder,
    canTransitionOrderStatus,
    cancelOrderWithSafeguards,
} from "@/lib/orderStateMachine";
import {
    cartPayloadSchema,
    paginationQuerySchema,
    orderStatusUpdateSchema,
} from "@/lib/validationSchemas";
import { POST as postCart } from "@/app/api/cart/route";
import { GET as getOrders } from "@/app/api/orders/route";
import { POST as postStoreOrder, GET as getStoreOrders } from "@/app/api/store/orders/route";

describe("Server-Side Checkout Pricing & Cart Normalization", () => {
    it("calculates subtotal, clamped discount, shipping, tax (0 default), and total", () => {
        const res = calculateOrderBreakdown({
            items: [
                { price: 50, quantity: 2 },
                { price: 20, quantity: 1 },
            ],
            coupon: { code: "SAVE25", discount: 25 },
            isPlusMember: false,
            applyShippingFee: true,
        });
        expect(res).toEqual({
            subtotal: 120,
            discountAmount: 30,
            shippingFee: 5,
            taxAmount: 0,
            total: 95,
        });
    });

    it("never produces negative totals even with >100% coupon", () => {
        const res = calculateOrderBreakdown({
            items: [{ price: 40, quantity: 1 }],
            coupon: { code: "CRAZY", discount: 150 },
            isPlusMember: true,
        });
        expect(res.discountAmount).toBe(40);
        expect(res.total).toBe(0);
    });

    it("merges duplicate cart items and rejects invalid quantities", () => {
        const merged = normalizeCartItems([
            { id: "b", quantity: 1 },
            { id: "a", quantity: 2 },
            { id: "b", quantity: 3 },
        ]);
        expect(merged.items).toEqual([
            { id: "a", quantity: 2 },
            { id: "b", quantity: 4 },
        ]);

        expect(normalizeCartItems([{ id: "a", quantity: 0 }]).error).toBeDefined();
    });
});

describe("Zod Schemas", () => {
    it("validates cart, pagination max limit, and order status", () => {
        expect(cartPayloadSchema.safeParse({ cart: { prod_1: 2 } }).success).toBe(true);
        expect(cartPayloadSchema.safeParse({ cart: { prod_1: -1 } }).success).toBe(false);

        const pageParsed = paginationQuerySchema.parse({ page: "2", limit: "500" });
        expect(pageParsed.page).toBe(2);
        expect(pageParsed.limit).toBe(50);

        expect(
            orderStatusUpdateSchema.safeParse({ orderId: "ord_1", status: "CANCELLED" }).success
        ).toBe(true);
        expect(
            orderStatusUpdateSchema.safeParse({ orderId: "ord_1", status: "INVALID" }).success
        ).toBe(false);
    });
});

describe("Order State Machine & Cancellation Safeguards", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockRestoreStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("enforces exact allowed transitions", () => {
        expect(canTransitionOrderStatus("ORDER_PLACED", "PROCESSING")).toBe(true);
        expect(canTransitionOrderStatus("ORDER_PLACED", "CANCELLED")).toBe(true);
        expect(canTransitionOrderStatus("ORDER_PLACED", "DELIVERED")).toBe(false);
        expect(canTransitionOrderStatus("PROCESSING", "SHIPPED")).toBe(true);
        expect(canTransitionOrderStatus("PROCESSING", "CANCELLED")).toBe(true);
        expect(canTransitionOrderStatus("SHIPPED", "DELIVERED")).toBe(true);
        expect(canTransitionOrderStatus("SHIPPED", "CANCELLED")).toBe(false);
        expect(canTransitionOrderStatus("DELIVERED", "CANCELLED")).toBe(false);
        expect(canTransitionOrderStatus("CANCELLED", "PROCESSING")).toBe(false);
    });

    it("enforces role-based cancellation rules", () => {
        expect(canCancelOrder({ status: "ORDER_PLACED" }, "customer").allowed).toBe(true);
        expect(canCancelOrder({ status: "PROCESSING" }, "customer").allowed).toBe(false);
        expect(canCancelOrder({ status: "PROCESSING" }, "seller").allowed).toBe(true);
        expect(canCancelOrder({ status: "SHIPPED" }, "seller").allowed).toBe(false);
    });

    it("cancels order and restores inventory exactly once inside a transaction", async () => {
        const txProductUpdate = vi.fn().mockResolvedValue({});
        const txOrderUpdate = vi.fn().mockResolvedValue({
            id: "ord_1",
            status: "CANCELLED",
            inventoryRestored: true,
        });

        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    {
                        id: "ord_1",
                        status: "ORDER_PLACED",
                        userId: "user_1",
                        storeId: "store_1",
                        isPaid: false,
                        paymentMethod: "COD",
                        paymentIntentId: null,
                        inventoryRestored: false,
                        refundId: null,
                        total: 50,
                    },
                ]),
                orderItem: {
                    findMany: vi.fn().mockResolvedValue([
                        { productId: "prod_1", quantity: 2 },
                    ]),
                },
                product: { update: txProductUpdate },
                order: { update: txOrderUpdate },
            };
            return cb(tx);
        });

        const res = await cancelOrderWithSafeguards({
            orderId: "ord_1",
            actorId: "user_1",
            actorRole: "customer",
            reason: "Changed mind",
        });

        expect(res.order.status).toBe("CANCELLED");
        expect(txProductUpdate).toHaveBeenCalledWith({
            where: { id: "prod_1" },
            data: { stockQuantity: { increment: 2 }, inStock: true },
        });
        expect(mockRestoreStock).toHaveBeenCalledWith("prod_1", 2);
        expect(mockRecordAuditLog).toHaveBeenCalled();
    });
});

describe("Cart Validation, Order Pagination & State Machine APIs", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("POST /api/cart rejects quantities exceeding available stockQuantity", async () => {
        mockAuth.mockResolvedValue({ userId: "user_1" });
        mockPrisma.product.findMany.mockResolvedValue([
            {
                id: "prod_1",
                name: "Headphones",
                inStock: true,
                stockQuantity: 1,
                store: { isActive: true },
            },
        ]);

        const req = new Request("http://localhost:3000/api/cart", {
            method: "POST",
            body: JSON.stringify({ cart: { prod_1: 3 } }),
        });
        const res = await postCart(req);
        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("CONFLICT");
    });

    it("GET /api/orders returns standardized paginated response", async () => {
        mockAuth.mockResolvedValue({ userId: "user_1" });
        mockPrisma.order.count.mockResolvedValue(15);
        mockPrisma.order.findMany.mockResolvedValue([{ id: "ord_1" }]);

        const req = new Request("http://localhost:3000/api/orders?page=2&limit=5");
        const res = await getOrders(req);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.pagination).toEqual({
            totalCount: 15,
            page: 2,
            limit: 5,
            totalPages: 3,
            hasNextPage: true,
            hasPrevPage: true,
        });
    });

    it("POST /api/store/orders rejects invalid status jumps with 409", async () => {
        mockAuth.mockResolvedValue({ userId: "seller_1" });
        mockAuthSeller.mockResolvedValue("store_1");
        mockPrisma.order.findFirst.mockResolvedValue({ id: "ord_1", status: "DELIVERED" });

        const req = new Request("http://localhost:3000/api/store/orders", {
            method: "POST",
            body: JSON.stringify({ orderId: "ord_1", status: "ORDER_PLACED" }),
        });
        const res = await postStoreOrder(req);
        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("CONFLICT");
    });

    it("GET /api/store/orders returns standardized paginated seller orders", async () => {
        mockAuth.mockResolvedValue({ userId: "seller_1" });
        mockAuthSeller.mockResolvedValue("store_1");
        mockPrisma.order.count.mockResolvedValue(2);
        mockPrisma.order.findMany.mockResolvedValue([{ id: "ord_1" }, { id: "ord_2" }]);

        const req = new Request("http://localhost:3000/api/store/orders?page=1&limit=10");
        const res = await getStoreOrders(req);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.orders).toHaveLength(2);
        expect(body.data.pagination.totalCount).toBe(2);
    });
});
