import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockAuth,
    mockHeaders,
    mockStripeCreate,
    mockReserveStock,
    mockRestoreStock,
    mockSyncStock,
    mockInvalidateCache,
    mockPrisma,
} = vi.hoisted(() => ({
    mockAuth: vi.fn(),
    mockHeaders: vi.fn(),
    mockStripeCreate: vi.fn(),
    mockReserveStock: vi.fn(),
    mockRestoreStock: vi.fn(),
    mockSyncStock: vi.fn(),
    mockInvalidateCache: vi.fn(),
    mockPrisma: {
        coupon: { findUnique: vi.fn() },
        order: { count: vi.fn(), deleteMany: vi.fn() },
        address: { findFirst: vi.fn() },
        product: { update: vi.fn() },
        user: { update: vi.fn() },
        $transaction: vi.fn(),
    },
}));

vi.mock("@clerk/nextjs/server", () => ({
    auth: (...args) => mockAuth(...args),
}));

vi.mock("next/headers", () => ({
    headers: (...args) => mockHeaders(...args),
}));

vi.mock("stripe", () => ({
    default: function () {
        return {
            checkout: {
                sessions: {
                    create: (...args) => mockStripeCreate(...args),
                },
            },
        };
    },
}));

vi.mock("@/lib/inventory", () => ({
    reserveStockInRedis: (...args) => mockReserveStock(...args),
    restoreStockInRedis: (...args) => mockRestoreStock(...args),
    syncStockToRedis: (...args) => mockSyncStock(...args),
}));

vi.mock("@/lib/productCache", () => ({
    invalidateProductCache: (...args) => mockInvalidateCache(...args),
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

import { placeOrderAction } from "@/app/actions/checkout";

function buildFormData({ items, addressId = "addr_1", paymentMethod = "COD" }) {
    const fd = new FormData();
    fd.append("items", JSON.stringify(items));
    fd.append("addressId", addressId);
    fd.append("paymentMethod", paymentMethod);
    return fd;
}

describe("Checkout Atomic Integer Stock Deduction & Rollback", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuth.mockResolvedValue({ userId: "user_1", has: () => false });
        mockHeaders.mockResolvedValue({ get: () => "http://localhost:3000" });
        mockReserveStock.mockResolvedValue({ reserved: true, remaining: 3 });
        mockPrisma.address.findFirst.mockResolvedValue({ id: "addr_1" });
        mockSyncStock.mockResolvedValue(undefined);
        mockRestoreStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
    });

    it("deducts integer stock and marks out of stock only when remaining reaches 0", async () => {
        const txProductUpdate = vi.fn().mockResolvedValue({});
        const txOrderCreate = vi.fn().mockResolvedValue({ id: "ord_1" });

        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    {
                        id: "prod_1",
                        name: "Widget",
                        price: 25,
                        inStock: true,
                        stockQuantity: 2,
                        storeId: "store_1",
                    },
                ]),
                product: { update: txProductUpdate },
                order: { create: txOrderCreate },
            };
            return cb(tx);
        });

        mockPrisma.user.update.mockResolvedValue({});

        const res = await placeOrderAction(
            buildFormData({ items: [{ id: "prod_1", quantity: 2 }], paymentMethod: "COD" })
        );

        expect(res.success).toBe(true);
        expect(txProductUpdate).toHaveBeenCalledWith({
            where: { id: "prod_1" },
            data: { stockQuantity: 0, inStock: false },
        });
        expect(mockSyncStock).toHaveBeenCalledWith("prod_1", 0);
        expect(mockInvalidateCache).toHaveBeenCalled();
    });

    it("prevents overselling and rolls back Redis reservation if PostgreSQL stock is insufficient", async () => {
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    {
                        id: "prod_1",
                        name: "Widget",
                        price: 25,
                        inStock: true,
                        stockQuantity: 1,
                        storeId: "store_1",
                    },
                ]),
                product: { update: vi.fn() },
                order: { create: vi.fn() },
            };
            return cb(tx);
        });

        const res = await placeOrderAction(
            buildFormData({ items: [{ id: "prod_1", quantity: 5 }], paymentMethod: "COD" })
        );

        expect(res.success).toBe(false);
        expect(res.error).toMatch(/Insufficient stock/i);
        expect(mockRestoreStock).toHaveBeenCalledWith("prod_1", 5);
    });

    it("restores PostgreSQL stock and deletes draft orders if Stripe session creation fails", async () => {
        const txProductUpdate = vi.fn().mockResolvedValue({ id: "prod_1", stockQuantity: 5 });
        const txOrderCreate = vi.fn().mockResolvedValue({ id: "ord_stripe_fail" });
        const txOrderDeleteMany = vi.fn().mockResolvedValue({ count: 1 });

        mockPrisma.$transaction
            .mockImplementationOnce(async (cb) => {
                const tx = {
                    $queryRaw: vi.fn().mockResolvedValue([
                        {
                            id: "prod_1",
                            name: "Widget",
                            price: 20,
                            inStock: true,
                            stockQuantity: 5,
                            storeId: "store_1",
                        },
                    ]),
                    product: { update: txProductUpdate },
                    order: { create: txOrderCreate },
                };
                return cb(tx);
            })
            .mockImplementationOnce(async (cb) => {
                const tx = {
                    product: { update: txProductUpdate },
                    order: { deleteMany: txOrderDeleteMany },
                };
                return cb(tx);
            });

        mockStripeCreate.mockRejectedValue(new Error("Stripe unavailable"));

        const res = await placeOrderAction(
            buildFormData({ items: [{ id: "prod_1", quantity: 2 }], paymentMethod: "STRIPE" })
        );

        expect(res.success).toBe(false);
        expect(res.error).toMatch(/payment gateway/i);
        expect(txProductUpdate).toHaveBeenLastCalledWith({
            where: { id: "prod_1" },
            data: { stockQuantity: { increment: 2 }, inStock: true },
            select: { id: true, stockQuantity: true },
        });
        expect(txOrderDeleteMany).toHaveBeenCalledWith({
            where: { id: { in: ["ord_stripe_fail"] } },
        });
    });
});
