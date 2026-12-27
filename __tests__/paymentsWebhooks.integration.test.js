import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockAuth,
    mockHeaders,
    mockConstructEvent,
    mockSessionsList,
    mockStripeCreate,
    mockRestoreStock,
    mockReserveStock,
    mockSyncStock,
    mockInvalidateCache,
    mockRecordAuditLog,
    mockCheckRateLimit,
    mockPrisma,
} = vi.hoisted(() => ({
    mockAuth: vi.fn(),
    mockHeaders: vi.fn(),
    mockConstructEvent: vi.fn(),
    mockSessionsList: vi.fn(),
    mockStripeCreate: vi.fn(),
    mockRestoreStock: vi.fn(),
    mockReserveStock: vi.fn(),
    mockSyncStock: vi.fn(),
    mockInvalidateCache: vi.fn(),
    mockRecordAuditLog: vi.fn(),
    mockCheckRateLimit: vi.fn(),
    mockPrisma: {
        stripeEvent: { findUnique: vi.fn(), create: vi.fn() },
        coupon: { findUnique: vi.fn() },
        address: { findFirst: vi.fn() },
        order: { count: vi.fn(), create: vi.fn(), findUnique: vi.fn(), delete: vi.fn() },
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
            webhooks: { constructEvent: (...args) => mockConstructEvent(...args) },
            checkout: {
                sessions: {
                    list: (...args) => mockSessionsList(...args),
                    create: (...args) => mockStripeCreate(...args),
                },
            },
            transfers: { create: vi.fn() },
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

vi.mock("@/lib/audit", () => ({
    recordAuditLog: (...args) => mockRecordAuditLog(...args),
}));

vi.mock("@/middlewares/rateLimit", () => ({
    couponApplyLimiter: {},
    checkRateLimit: (...args) => mockCheckRateLimit(...args),
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

import { POST as stripeWebhook } from "@/app/api/stripe/route";
import { POST as validateCoupon } from "@/app/api/coupon/route";
import { placeOrderAction } from "@/app/actions/checkout";

describe("Stripe Webhook Failure, Signature & Idempotency Tests", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
        mockRestoreStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("rejects invalid webhook signatures with 400", async () => {
        mockConstructEvent.mockImplementation(() => {
            throw new Error("Invalid signature");
        });

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "bad_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(400);
    });

    it("restores integer stockQuantity and deletes draft order on checkout.session.expired", async () => {
        mockConstructEvent.mockReturnValue({
            id: "evt_expired_1",
            type: "checkout.session.expired",
            data: { object: { object: "checkout.session", metadata: { appId: "ShopKart", orderId: "ord_exp" } } },
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);

        const txProductUpdate = vi.fn().mockResolvedValue({});
        const txOrderDelete = vi.fn().mockResolvedValue({});

        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                stripeEvent: { create: vi.fn().mockResolvedValue({}) },
                order: {
                    findUnique: vi.fn().mockResolvedValue({
                        id: "ord_exp",
                        isPaid: false,
                        orderItems: [{ productId: "prod_1", quantity: 3 }],
                    }),
                    delete: txOrderDelete,
                },
                product: { update: txProductUpdate },
            };
            return cb(tx);
        });

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        expect(txProductUpdate).toHaveBeenCalledWith({
            where: { id: "prod_1" },
            data: { stockQuantity: { increment: 3 }, inStock: true },
        });
        expect(txOrderDelete).toHaveBeenCalledWith({ where: { id: "ord_exp" } });
        expect(mockRestoreStock).toHaveBeenCalledWith("prod_1", 3);
        expect(mockRecordAuditLog).toHaveBeenCalled();
    });

    it("ignores payment_intent.succeeded so double transfers cannot occur", async () => {
        mockConstructEvent.mockReturnValue({
            id: "evt_pi_ignored",
            type: "payment_intent.succeeded",
            data: { object: {} },
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);
        mockPrisma.stripeEvent.create.mockResolvedValue({});

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("activates Store.stripeAccountStatus on account.updated when charges_enabled, payouts_enabled & details_submitted", async () => {
        mockConstructEvent.mockReturnValue({
            id: "evt_acct_active_1",
            type: "account.updated",
            data: {
                object: {
                    id: "acct_vendor_1",
                    charges_enabled: true,
                    payouts_enabled: true,
                    details_submitted: true,
                    requirements: { currently_due: [], disabled_reason: null },
                },
            },
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);

        const txStoreFindFirst = vi.fn().mockResolvedValue({
            id: "store_1",
            stripeAccountId: "acct_vendor_1",
            stripeAccountStatus: "pending",
        });
        const txStoreUpdate = vi.fn().mockResolvedValue({});
        const txStripeEventCreate = vi.fn().mockResolvedValue({});
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            return cb({
                stripeEvent: { create: txStripeEventCreate },
                store: { findFirst: txStoreFindFirst, update: txStoreUpdate },
            });
        });

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        expect(txStripeEventCreate).toHaveBeenCalledWith({ data: { id: "evt_acct_active_1" } });
        expect(txStoreUpdate).toHaveBeenCalledWith({
            where: { id: "store_1" },
            data: { stripeAccountStatus: "active" },
        });
    });

    it("keeps Store.stripeAccountStatus pending on account.updated when onboarding incomplete", async () => {
        mockConstructEvent.mockReturnValue({
            id: "evt_acct_pending_1",
            type: "account.updated",
            data: {
                object: {
                    id: "acct_vendor_2",
                    charges_enabled: false,
                    payouts_enabled: false,
                    details_submitted: true,
                    requirements: { currently_due: ["external_account"], disabled_reason: null },
                },
            },
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);

        const txStoreFindFirst = vi.fn().mockResolvedValue({
            id: "store_2",
            stripeAccountId: "acct_vendor_2",
            stripeAccountStatus: "active",
        });
        const txStoreUpdate = vi.fn().mockResolvedValue({});
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            return cb({
                stripeEvent: { create: vi.fn().mockResolvedValue({}) },
                store: { findFirst: txStoreFindFirst, update: txStoreUpdate },
            });
        });

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        expect(txStoreUpdate).toHaveBeenCalledWith({
            where: { id: "store_2" },
            data: { stripeAccountStatus: "pending" },
        });
    });

    it("verifies account.updated signed with STRIPE_CONNECT_WEBHOOK_SECRET when platform secret fails", async () => {
        process.env.STRIPE_WEBHOOK_SECRET = "whsec_platform";
        process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_connect";

        mockConstructEvent.mockImplementation((body, sig, secret) => {
            if (secret === "whsec_connect") {
                return {
                    id: "evt_dual_connect_1",
                    type: "account.updated",
                    account: "acct_vendor_dual",
                    data: {
                        object: {
                            id: "acct_vendor_dual",
                            charges_enabled: true,
                            payouts_enabled: true,
                            details_submitted: true,
                            requirements: { currently_due: [], disabled_reason: null },
                        },
                    },
                };
            }
            throw new Error("Signature mismatch");
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);

        const txStoreUpdate = vi.fn().mockResolvedValue({});
        mockPrisma.$transaction.mockImplementation(async (cb) =>
            cb({
                stripeEvent: { create: vi.fn().mockResolvedValue({}) },
                store: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: "store_dual",
                        stripeAccountId: "acct_vendor_dual",
                        stripeAccountStatus: "pending",
                    }),
                    update: txStoreUpdate,
                },
            })
        );

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "connect_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        expect(mockConstructEvent).toHaveBeenCalledTimes(2);
        expect(txStoreUpdate).toHaveBeenCalledWith({
            where: { id: "store_dual" },
            data: { stripeAccountStatus: "active" },
        });
    });

    it("rejects with 400 when neither platform nor connect signing secret verifies", async () => {
        process.env.STRIPE_WEBHOOK_SECRET = "whsec_platform";
        process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_connect";
        mockConstructEvent.mockImplementation(() => {
            throw new Error("No matching signature");
        });

        const res = await stripeWebhook(
            new Request("http://localhost:3000/api/stripe", {
                method: "POST",
                headers: { "stripe-signature": "forged_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(400);
        expect(mockConstructEvent).toHaveBeenCalledTimes(2);
    });
});

describe("Coupon API Validation & Rate Limiting", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuth.mockResolvedValue({ userId: "user_1", has: () => false });
        mockCheckRateLimit.mockResolvedValue({ success: true });
    });

    it("returns 429 when rate limited", async () => {
        mockCheckRateLimit.mockResolvedValue({ success: false });
        const res = await validateCoupon(
            new Request("http://localhost:3000/api/coupon", {
                method: "POST",
                body: JSON.stringify({ code: "SAVE10" }),
            })
        );
        expect(res.status).toBe(429);
    });

    it("returns 404 for expired/missing coupons and 403 for ineligible Plus/new-user coupons", async () => {
        mockPrisma.coupon.findUnique.mockResolvedValueOnce(null);
        const notFound = await validateCoupon(
            new Request("http://localhost:3000/api/coupon", {
                method: "POST",
                body: JSON.stringify({ code: "EXPIRED" }),
            })
        );
        expect(notFound.status).toBe(404);

        mockPrisma.coupon.findUnique.mockResolvedValueOnce({ code: "WELCOME", forNewUser: true, forMember: false });
        mockPrisma.order.count.mockResolvedValueOnce(1);
        const notNew = await validateCoupon(
            new Request("http://localhost:3000/api/coupon", {
                method: "POST",
                body: JSON.stringify({ code: "WELCOME" }),
            })
        );
        expect(notNew.status).toBe(403);

        mockPrisma.coupon.findUnique.mockResolvedValueOnce({ code: "PLUS20", forNewUser: false, forMember: true });
        const notPlus = await validateCoupon(
            new Request("http://localhost:3000/api/coupon", {
                method: "POST",
                body: JSON.stringify({ code: "PLUS20" }),
            })
        );
        expect(notPlus.status).toBe(403);
    });

    it("allows a new non-Plus user to use a coupon marked BOTH forNewUser and forMember, and blocks repeat non-Plus users", async () => {
        mockPrisma.coupon.findUnique.mockResolvedValue({ code: "NEWORPLUS", forNewUser: true, forMember: true });

        mockPrisma.order.count.mockResolvedValueOnce(0);
        const newUserRes = await validateCoupon(
            new Request("http://localhost:3000/api/coupon", {
                method: "POST",
                body: JSON.stringify({ code: "NEWORPLUS" }),
            })
        );
        expect(newUserRes.status).toBe(200);

        mockPrisma.order.count.mockResolvedValueOnce(2);
        const repeatUserRes = await validateCoupon(
            new Request("http://localhost:3000/api/coupon", {
                method: "POST",
                body: JSON.stringify({ code: "NEWORPLUS" }),
            })
        );
        expect(repeatUserRes.status).toBe(403);
    });
});

describe("Multi-Vendor Checkout Separation & Manipulated Price Protection", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuth.mockResolvedValue({ userId: "buyer_1", has: () => false });
        mockHeaders.mockResolvedValue({ get: () => "http://localhost:3000" });
        mockPrisma.address.findFirst.mockResolvedValue({ id: "addr_1" });
        mockReserveStock.mockResolvedValue({ reserved: true, remaining: 5 });
        mockSyncStock.mockResolvedValue(undefined);
        mockInvalidateCache.mockResolvedValue(undefined);
    });

    it("splits items across 2 stores into 2 orders, ignores client price, and charges shipping once", async () => {
        const createdOrders = [];
        mockPrisma.$transaction.mockImplementation(async (cb) => {
            const tx = {
                $queryRaw: vi.fn()
                    .mockResolvedValueOnce([
                        { id: "prod_a", name: "Item A", price: 100, inStock: true, stockQuantity: 5, storeId: "store_a" },
                    ])
                    .mockResolvedValueOnce([
                        { id: "prod_b", name: "Item B", price: 50, inStock: true, stockQuantity: 5, storeId: "store_b" },
                    ]),
                product: { update: vi.fn().mockResolvedValue({}) },
                order: {
                    create: vi.fn().mockImplementation(async ({ data }) => {
                        createdOrders.push(data);
                        return { id: `ord_${createdOrders.length}` };
                    }),
                },
            };
            return cb(tx);
        });
        mockPrisma.user.update.mockResolvedValue({});

        const fd = new FormData();
        fd.append("addressId", "addr_1");
        fd.append("paymentMethod", "COD");
        // Client tries to spoof price = 0.01
        fd.append("items", JSON.stringify([
            { id: "prod_a", quantity: 1, price: 0.01 },
            { id: "prod_b", quantity: 2, price: 0.01 },
        ]));

        const res = await placeOrderAction(fd);
        expect(res.success).toBe(true);
        expect(createdOrders).toHaveLength(2);
        expect(createdOrders[0].storeId).toBe("store_a");
        expect(createdOrders[0].subtotal).toBe(100);
        expect(createdOrders[0].shippingFee).toBe(5);
        expect(createdOrders[0].total).toBe(105);
        expect(createdOrders[1].storeId).toBe("store_b");
        expect(createdOrders[1].subtotal).toBe(100);
        expect(createdOrders[1].shippingFee).toBe(0);
        expect(createdOrders[1].total).toBe(100);
    });
});
