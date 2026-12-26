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
        store: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
        product: { findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
        order: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
        orderItem: { count: vi.fn(), findMany: vi.fn() },
        coupon: { findMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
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
    syncStockToRedis: vi.fn(),
    deleteStockFromRedis: vi.fn(),
}));

vi.mock("@/lib/productCache", () => ({
    invalidateProductCache: (...args) => mockInvalidateCache(...args),
}));

vi.mock("@/lib/audit", () => ({
    recordAuditLog: (...args) => mockRecordAuditLog(...args),
}));

vi.mock("@/configs/imagekit", () => ({
    default: {
        files: { upload: vi.fn(), list: vi.fn(), delete: vi.fn() },
        helper: { buildSrc: vi.fn() },
    },
    toFile: vi.fn(),
}));

vi.mock("@/lib/imagekit", () => ({
    cleanupUnusedImages: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

import { POST as approveStore } from "@/app/api/admin/approve-store/route";
import { POST as toggleStore } from "@/app/api/admin/toggle-store/route";
import { GET as getAdminStores } from "@/app/api/admin/stores/route";
import { GET as getAdminDashboard } from "@/app/api/admin/dashboard/route";
import { GET as getAdminCoupons } from "@/app/api/admin/coupon/route";
import { PATCH as patchProduct, DELETE as deleteProduct } from "@/app/api/store/product/route";
import { POST as postStoreOrder } from "@/app/api/store/orders/route";
import { POST as cancelOrder } from "@/app/api/orders/cancel/route";

describe("RBAC & Cross-Tenant Ownership Integration Tests", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockRestoreStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("rejects shoppers from all admin endpoints", async () => {
        mockAuth.mockResolvedValue({
            userId: "shopper_1",
            sessionClaims: { metadata: { role: "shopper" } },
        });

        const checks = [
            approveStore(new Request("http://localhost:3000/api/admin/approve-store", {
                method: "POST",
                body: JSON.stringify({ storeId: "s1", status: "approved" }),
            })),
            toggleStore(new Request("http://localhost:3000/api/admin/toggle-store", {
                method: "POST",
                body: JSON.stringify({ storeId: "s1" }),
            })),
            getAdminStores(new Request("http://localhost:3000/api/admin/stores")),
            getAdminDashboard(new Request("http://localhost:3000/api/admin/dashboard")),
            getAdminCoupons(new Request("http://localhost:3000/api/admin/coupon")),
        ];

        const responses = await Promise.all(checks);
        for (const res of responses) {
            expect(res.status).toBe(401);
        }
    });

    it("rejects unauthenticated requests across admin, vendor, and cancel endpoints", async () => {
        mockAuth.mockResolvedValue({ userId: null, sessionClaims: null });

        expect((await getAdminDashboard(new Request("http://localhost:3000/api/admin/dashboard"))).status).toBe(401);
        expect((await patchProduct(new Request("http://localhost:3000/api/store/product", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ productId: "p1", price: 10 }),
        }))).status).toBe(401);
        expect((await cancelOrder(new Request("http://localhost:3000/api/orders/cancel", {
            method: "POST",
            body: JSON.stringify({ orderId: "ord_1" }),
        }))).status).toBe(401);
    });

    it("prevents Vendor A from updating or deleting Vendor B's product", async () => {
        mockAuth.mockResolvedValue({ userId: "vendor_a" });
        mockAuthSeller.mockResolvedValue("store_a");
        mockPrisma.product.findFirst.mockResolvedValue(null);

        const patchRes = await patchProduct(
            new Request("http://localhost:3000/api/store/product", {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ productId: "vendor_b_prod", price: 1 }),
            })
        );
        expect(patchRes.status).toBe(404);
        expect(mockPrisma.product.update).not.toHaveBeenCalled();

        const delRes = await deleteProduct(
            new Request("http://localhost:3000/api/store/product?productId=vendor_b_prod", {
                method: "DELETE",
            })
        );
        expect(delRes.status).toBe(404);
        expect(mockPrisma.product.delete).not.toHaveBeenCalled();
    });

    it("prevents Vendor A from modifying Vendor B's order status", async () => {
        mockAuth.mockResolvedValue({ userId: "vendor_a" });
        mockAuthSeller.mockResolvedValue("store_a");
        mockPrisma.order.findFirst.mockResolvedValue(null);

        const res = await postStoreOrder(
            new Request("http://localhost:3000/api/store/orders", {
                method: "POST",
                body: JSON.stringify({ orderId: "vendor_b_order", status: "PROCESSING" }),
            })
        );
        expect(res.status).toBe(404);
        expect(mockPrisma.order.update).not.toHaveBeenCalled();
    });

    it("prevents Customer A from cancelling Customer B's order", async () => {
        mockAuth.mockResolvedValue({ userId: "customer_a" });
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn().mockResolvedValue([
                    {
                        id: "ord_customer_b",
                        status: "ORDER_PLACED",
                        userId: "customer_b",
                        storeId: "store_1",
                        isPaid: false,
                        paymentMethod: "COD",
                        inventoryRestored: false,
                    },
                ]),
            };
            return cb(tx);
        });

        const res = await cancelOrder(
            new Request("http://localhost:3000/api/orders/cancel", {
                method: "POST",
                body: JSON.stringify({ orderId: "ord_customer_b", reason: "Hijack attempt" }),
            })
        );
        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("NOT_FOUND");
    });

    it("returns 403 when a non-seller tries to update store orders", async () => {
        mockAuth.mockResolvedValue({ userId: "shopper_1" });
        mockAuthSeller.mockResolvedValue(false);

        const res = await postStoreOrder(
            new Request("http://localhost:3000/api/store/orders", {
                method: "POST",
                body: JSON.stringify({ orderId: "ord_1", status: "PROCESSING" }),
            })
        );
        expect(res.status).toBe(403);
    });
});
