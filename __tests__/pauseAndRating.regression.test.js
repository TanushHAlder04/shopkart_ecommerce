import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockAuth,
    mockAuthSeller,
    mockHeaders,
    mockCheckRateLimit,
    mockReserveStock,
    mockRestoreStock,
    mockSyncStock,
    mockInvalidateCache,
    mockRecordAuditLog,
    mockPrisma,
} = vi.hoisted(() => ({
    mockAuth: vi.fn(),
    mockAuthSeller: vi.fn(),
    mockHeaders: vi.fn(),
    mockCheckRateLimit: vi.fn(),
    mockReserveStock: vi.fn(),
    mockRestoreStock: vi.fn(),
    mockSyncStock: vi.fn(),
    mockInvalidateCache: vi.fn(),
    mockRecordAuditLog: vi.fn(),
    mockPrisma: {
        product: {
            findFirst: vi.fn(),
            findMany: vi.fn(),
            count: vi.fn(),
            update: vi.fn(),
        },
        address: { findFirst: vi.fn() },
        order: { findFirst: vi.fn(), count: vi.fn() },
        rating: { findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
        user: { update: vi.fn() },
        $transaction: vi.fn(),
    },
}));

vi.mock("@clerk/nextjs/server", () => ({
    auth: (...args) => mockAuth(...args),
}));

vi.mock("@/middlewares/authSeller", () => ({
    default: (...args) => mockAuthSeller(...args),
}));

vi.mock("next/headers", () => ({
    headers: (...args) => mockHeaders(...args),
}));

vi.mock("@/middlewares/rateLimit", () => ({
    reviewLimiter: {},
    checkRateLimit: (...args) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/inventory", () => ({
    reserveStockInRedis: (...args) => mockReserveStock(...args),
    restoreStockInRedis: (...args) => mockRestoreStock(...args),
    syncStockToRedis: (...args) => mockSyncStock(...args),
}));

vi.mock("@/lib/productCache", () => ({
    buildCatalogCacheKey: vi.fn().mockResolvedValue(null),
    getCachedCatalog: vi.fn().mockResolvedValue(null),
    setCachedCatalog: vi.fn().mockResolvedValue(undefined),
    invalidateProductCache: (...args) => mockInvalidateCache(...args),
}));

vi.mock("@/lib/audit", () => ({
    recordAuditLog: (...args) => mockRecordAuditLog(...args),
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

import { POST as toggleStock } from "@/app/api/store/stock-toggle/route";
import { GET as getProducts } from "@/app/api/products/route";
import { POST as postRating } from "@/app/api/rating/route";
import { placeOrderAction } from "@/app/actions/checkout";

describe("P0 Regression: Product isPaused vs inStock Trigger Separation", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuth.mockResolvedValue({ userId: "seller_1", has: () => false });
        mockAuthSeller.mockResolvedValue("store_1");
        mockHeaders.mockResolvedValue({ get: () => "http://localhost:3000" });
        mockSyncStock.mockResolvedValue(undefined);
        mockRestoreStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("stock 10 + pause sets isPaused=true and leaves inStock=true", async () => {
        mockPrisma.product.findFirst.mockResolvedValue({
            id: "p1",
            storeId: "store_1",
            stockQuantity: 10,
            inStock: true,
            isPaused: false,
        });
        mockPrisma.product.update.mockResolvedValue({
            id: "p1",
            stockQuantity: 10,
            inStock: true,
            isPaused: true,
        });

        const res = await toggleStock(
            new Request("http://localhost:3000/api/store/stock-toggle", {
                method: "POST",
                body: JSON.stringify({ productId: "p1" }),
            })
        );
        expect(res.status).toBe(200);
        expect(mockPrisma.product.update).toHaveBeenCalledWith({
            where: { id: "p1" },
            data: { isPaused: true },
        });
        const body = await res.json();
        expect(body.product.inStock).toBe(true);
        expect(body.product.isPaused).toBe(true);
    });

    it("unpause sets isPaused=false", async () => {
        mockPrisma.product.findFirst.mockResolvedValue({
            id: "p1",
            storeId: "store_1",
            stockQuantity: 10,
            inStock: true,
            isPaused: true,
        });
        mockPrisma.product.update.mockResolvedValue({
            id: "p1",
            stockQuantity: 10,
            inStock: true,
            isPaused: false,
        });

        const res = await toggleStock(
            new Request("http://localhost:3000/api/store/stock-toggle", {
                method: "POST",
                body: JSON.stringify({ productId: "p1", isPaused: false }),
            })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.product.isPaused).toBe(false);
    });

    it("replenishing stock updates stockQuantity/inStock without auto-unpausing", async () => {
        mockPrisma.product.findFirst.mockResolvedValue({
            id: "p1",
            storeId: "store_1",
            stockQuantity: 0,
            inStock: false,
            isPaused: true,
        });
        mockPrisma.product.update.mockResolvedValue({
            id: "p1",
            stockQuantity: 15,
            inStock: true,
            isPaused: true,
        });

        const res = await toggleStock(
            new Request("http://localhost:3000/api/store/stock-toggle", {
                method: "POST",
                body: JSON.stringify({ productId: "p1", stockQuantity: 15 }),
            })
        );
        expect(res.status).toBe(200);
        expect(mockPrisma.product.update).toHaveBeenCalledWith({
            where: { id: "p1" },
            data: { stockQuantity: 15, inStock: true },
        });
        const body = await res.json();
        expect(body.product.isPaused).toBe(true);
        expect(body.product.inStock).toBe(true);
    });

    it("storefront GET /api/products excludes paused products", async () => {
        mockPrisma.product.count.mockResolvedValue(0);
        mockPrisma.product.findMany.mockResolvedValue([]);

        await getProducts(new Request("http://localhost:3000/api/products"));
        expect(mockPrisma.product.count).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    inStock: true,
                    isPaused: false,
                    stockQuantity: { gt: 0 },
                }),
            })
        );
    });

    it("checkout blocks paused product BEFORE reserving in Redis", async () => {
        mockAuth.mockResolvedValue({ userId: "buyer_1", has: () => false });
        mockPrisma.address.findFirst.mockResolvedValue({ id: "addr_1" });
        mockPrisma.product.findMany.mockResolvedValue([
            { id: "p_paused", name: "Paused Item", inStock: true, isPaused: true, stockQuantity: 10 },
        ]);

        const fd = new FormData();
        fd.append("addressId", "addr_1");
        fd.append("paymentMethod", "COD");
        fd.append("items", JSON.stringify([{ id: "p_paused", quantity: 1 }]));

        const res = await placeOrderAction(fd);
        expect(res.success).toBe(false);
        expect(res.error).toMatch(/paused/i);
        expect(mockReserveStock).not.toHaveBeenCalled();
    });

    it("checkout allows available, unpaused product", async () => {
        mockAuth.mockResolvedValue({ userId: "buyer_1", has: () => false });
        mockPrisma.address.findFirst.mockResolvedValue({ id: "addr_1" });
        mockPrisma.product.findMany.mockResolvedValue([
            { id: "p_live", name: "Live Item", inStock: true, isPaused: false, stockQuantity: 5 },
        ]);
        mockReserveStock.mockResolvedValue({ reserved: true, remaining: 4 });
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    { id: "p_live", name: "Live Item", price: 20, inStock: true, isPaused: false, stockQuantity: 5, storeId: "store_1" },
                ]),
                product: { update: vi.fn().mockResolvedValue({}) },
                order: { create: vi.fn().mockResolvedValue({ id: "ord_ok" }) },
            };
            return cb(tx);
        });
        mockPrisma.user.update.mockResolvedValue({});

        const fd = new FormData();
        fd.append("addressId", "addr_1");
        fd.append("paymentMethod", "COD");
        fd.append("items", JSON.stringify([{ id: "p_live", quantity: 1 }]));

        const res = await placeOrderAction(fd);
        expect(res.success).toBe(true);
    });
});

describe("P1 Regression: /api/rating Authorization & Validation", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuth.mockResolvedValue({ userId: "user_owner" });
        mockCheckRateLimit.mockResolvedValue({ success: true });
    });

    const makeReq = (body) =>
        new Request("http://localhost:3000/api/rating", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });

    it("allows owner with DELIVERED order and purchased product", async () => {
        mockPrisma.order.findFirst.mockResolvedValue({
            id: "ord_1",
            userId: "user_owner",
            status: "DELIVERED",
            orderItems: [{ productId: "prod_1" }],
        });
        mockPrisma.rating.findFirst.mockResolvedValue(null);
        mockPrisma.rating.create.mockResolvedValue({ id: "rat_1", rating: 5 });

        const res = await postRating(
            makeReq({ orderId: "ord_1", productId: "prod_1", rating: 5, review: "Awesome product!" })
        );
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.rating.id).toBe("rat_1");
    });

    it("rejects unauthenticated request with 401", async () => {
        mockAuth.mockResolvedValue({ userId: null });
        const res = await postRating(
            makeReq({ orderId: "ord_1", productId: "prod_1", rating: 5, review: "Good" })
        );
        expect(res.status).toBe(401);
    });

    it("rejects invalid rating value (>5) with 400", async () => {
        const res = await postRating(
            makeReq({ orderId: "ord_1", productId: "prod_1", rating: 6, review: "" })
        );
        expect(res.status).toBe(400);
    });

    it("allows rating with NO written review, empty review, or whitespace-only review", async () => {
        mockPrisma.order.findFirst.mockResolvedValue({
            id: "ord_1",
            userId: "user_owner",
            status: "DELIVERED",
            orderItems: [{ productId: "prod_1" }],
        });
        mockPrisma.rating.findFirst.mockResolvedValue(null);
        mockPrisma.rating.create.mockResolvedValue({ id: "rat_no_rev", rating: 5, review: "" });

        for (const payload of [
            { orderId: "ord_1", productId: "prod_1", rating: 5 },
            { orderId: "ord_1", productId: "prod_1", rating: 4, review: "" },
            { orderId: "ord_1", productId: "prod_1", rating: 3, review: "    " },
        ]) {
            const res = await postRating(makeReq(payload));
            expect(res.status).toBe(201);
            expect(mockPrisma.rating.create).toHaveBeenLastCalledWith({
                data: {
                    userId: "user_owner",
                    productId: "prod_1",
                    orderId: "ord_1",
                    rating: payload.rating,
                    review: "",
                },
                include: { user: { select: { name: true, image: true } } },
            });
        }
    });

    it("rejects another user's order with 403", async () => {
        mockPrisma.order.findFirst.mockResolvedValue(null);
        const res = await postRating(
            makeReq({ orderId: "ord_other", productId: "prod_1", rating: 4, review: "Nice", userId: "spoofed_id" })
        );
        expect(res.status).toBe(403);
        expect(mockPrisma.order.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: "ord_other", userId: "user_owner" },
            })
        );
    });

    it("rejects pending order with 403", async () => {
        mockPrisma.order.findFirst.mockResolvedValue({
            id: "ord_pending",
            userId: "user_owner",
            status: "ORDER_PLACED",
            orderItems: [{ productId: "prod_1" }],
        });
        const res = await postRating(
            makeReq({ orderId: "ord_pending", productId: "prod_1", rating: 5, review: "Too early" })
        );
        expect(res.status).toBe(403);
    });

    it("rejects cancelled order with 403", async () => {
        mockPrisma.order.findFirst.mockResolvedValue({
            id: "ord_cancelled",
            userId: "user_owner",
            status: "CANCELLED",
            orderItems: [{ productId: "prod_1" }],
        });
        const res = await postRating(
            makeReq({ orderId: "ord_cancelled", productId: "prod_1", rating: 1, review: "Cancelled" })
        );
        expect(res.status).toBe(403);
    });

    it("rejects product not present in order with 403", async () => {
        mockPrisma.order.findFirst.mockResolvedValue({
            id: "ord_1",
            userId: "user_owner",
            status: "DELIVERED",
            orderItems: [],
        });
        const res = await postRating(
            makeReq({ orderId: "ord_1", productId: "prod_not_bought", rating: 5, review: "Fake review" })
        );
        expect(res.status).toBe(403);
    });

    it("returns 409 on duplicate rating (both pre-check and P2002 race)", async () => {
        mockPrisma.order.findFirst.mockResolvedValue({
            id: "ord_1",
            userId: "user_owner",
            status: "DELIVERED",
            orderItems: [{ productId: "prod_1" }],
        });
        mockPrisma.rating.findFirst.mockResolvedValueOnce({ id: "existing" });
        const dupRes = await postRating(
            makeReq({ orderId: "ord_1", productId: "prod_1", rating: 5, review: "Duplicate" })
        );
        expect(dupRes.status).toBe(409);

        mockPrisma.rating.findFirst.mockResolvedValueOnce(null);
        mockPrisma.rating.create.mockRejectedValueOnce({ code: "P2002" });
        const raceRes = await postRating(
            makeReq({ orderId: "ord_1", productId: "prod_1", rating: 5, review: "Concurrent dup" })
        );
        expect(raceRes.status).toBe(409);
    });
});
