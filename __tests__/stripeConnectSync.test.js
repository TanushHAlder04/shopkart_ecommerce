import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockConstructEvent,
    mockAccountsRetrieve,
    mockRecordAuditLog,
    mockRedisGet,
    mockRedisSet,
    mockPrisma,
} = vi.hoisted(() => ({
    mockConstructEvent: vi.fn(),
    mockAccountsRetrieve: vi.fn(),
    mockRecordAuditLog: vi.fn(),
    mockRedisGet: vi.fn(),
    mockRedisSet: vi.fn(),
    mockPrisma: {
        stripeEvent: { findUnique: vi.fn(), create: vi.fn() },
        store: { findFirst: vi.fn(), update: vi.fn() },
        $transaction: vi.fn(),
    },
}));

vi.mock("stripe", () => ({
    default: function () {
        return {
            webhooks: { constructEvent: (...args) => mockConstructEvent(...args) },
            accounts: { retrieve: (...args) => mockAccountsRetrieve(...args) },
        };
    },
}));

vi.mock("@/lib/audit", () => ({
    recordAuditLog: (...args) => mockRecordAuditLog(...args),
}));

vi.mock("@/lib/redis", () => ({
    redis: {
        get: (...args) => mockRedisGet(...args),
        set: (...args) => mockRedisSet(...args),
    },
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

import {
    mapStripeAccountStatus,
    syncConnectedAccountFromStripe,
} from "@/lib/stripeConnect";
import { POST as connectWebhook } from "@/app/api/stripe/connect/route";

describe("Stripe Connect Status Mapping", () => {
    it("maps unlinked, pending, active, and restricted accounts accurately", () => {
        expect(mapStripeAccountStatus(null)).toBe("unlinked");
        expect(mapStripeAccountStatus({ id: null })).toBe("unlinked");

        expect(
            mapStripeAccountStatus({
                id: "acct_active",
                charges_enabled: true,
                payouts_enabled: true,
                details_submitted: true,
                requirements: { currently_due: [], disabled_reason: null },
            })
        ).toBe("active");

        // Onboarding submitted but charges or payouts not enabled
        expect(
            mapStripeAccountStatus({
                id: "acct_no_payouts",
                charges_enabled: true,
                payouts_enabled: false,
                details_submitted: true,
                requirements: { currently_due: [], disabled_reason: null },
            })
        ).toBe("pending");

        // Outstanding requirements.currently_due keeps status pending
        expect(
            mapStripeAccountStatus({
                id: "acct_due",
                charges_enabled: true,
                payouts_enabled: true,
                details_submitted: true,
                requirements: { currently_due: ["individual.verification.document"], disabled_reason: null },
            })
        ).toBe("pending");

        // disabled_reason marks account restricted
        expect(
            mapStripeAccountStatus({
                id: "acct_restricted",
                charges_enabled: false,
                payouts_enabled: false,
                details_submitted: true,
                requirements: { currently_due: [], disabled_reason: "rejected.fraud" },
            })
        ).toBe("restricted");
    });
});

describe("Stripe Connect Webhook (/api/stripe/connect)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.STRIPE_SECRET_KEY = "sk_test_mock";
        process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_connect_test";
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("rejects invalid webhook signatures with 400", async () => {
        mockConstructEvent.mockImplementation(() => {
            throw new Error("Bad signature");
        });

        const res = await connectWebhook(
            new Request("http://localhost:3000/api/stripe/connect", {
                method: "POST",
                headers: { "stripe-signature": "invalid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(400);
    });

    it("returns idempotent response on duplicate event", async () => {
        mockConstructEvent.mockReturnValue({ id: "evt_dup_conn", type: "account.updated", data: { object: { id: "acct_1" } } });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue({ id: "evt_dup_conn" });

        const res = await connectWebhook(
            new Request("http://localhost:3000/api/stripe/connect", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ received: true, idempotent: true });
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("handles unknown connected account safely with 200 skipped", async () => {
        mockConstructEvent.mockReturnValue({
            id: "evt_unknown_acct",
            type: "account.updated",
            data: { object: { id: "acct_unknown", charges_enabled: true, payouts_enabled: true, details_submitted: true } },
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);
        mockPrisma.$transaction.mockImplementation(async (cb) =>
            cb({
                stripeEvent: { create: vi.fn().mockResolvedValue({}) },
                store: { findFirst: vi.fn().mockResolvedValue(null), update: vi.fn() },
            })
        );

        const res = await connectWebhook(
            new Request("http://localhost:3000/api/stripe/connect", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ received: true, skipped: true });
    });

    it("updates pending store to active and records audit log on valid account.updated", async () => {
        mockConstructEvent.mockReturnValue({
            id: "evt_valid_conn",
            type: "account.updated",
            data: {
                object: {
                    id: "acct_1",
                    charges_enabled: true,
                    payouts_enabled: true,
                    details_submitted: true,
                    requirements: { currently_due: [], disabled_reason: null },
                },
            },
        });
        mockPrisma.stripeEvent.findUnique.mockResolvedValue(null);

        const txStoreUpdate = vi.fn().mockResolvedValue({});
        mockPrisma.$transaction.mockImplementation(async (cb) =>
            cb({
                stripeEvent: { create: vi.fn().mockResolvedValue({}) },
                store: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: "store_1",
                        stripeAccountId: "acct_1",
                        stripeAccountStatus: "pending",
                    }),
                    update: txStoreUpdate,
                },
            })
        );

        const res = await connectWebhook(
            new Request("http://localhost:3000/api/stripe/connect", {
                method: "POST",
                headers: { "stripe-signature": "valid_sig" },
                body: "{}",
            })
        );
        expect(res.status).toBe(200);
        expect(txStoreUpdate).toHaveBeenCalledWith({
            where: { id: "store_1" },
            data: { stripeAccountStatus: "active" },
        });
        expect(mockRecordAuditLog).toHaveBeenCalled();
    });
});

describe("Stripe API Retrieval Fallback (syncConnectedAccountFromStripe)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.STRIPE_SECRET_KEY = "sk_test_mock";
        mockRedisGet.mockResolvedValue(null);
        mockRedisSet.mockResolvedValue("OK");
        mockRecordAuditLog.mockResolvedValue(null);
    });

    it("updates pending store to active when Stripe account is fully enabled", async () => {
        mockAccountsRetrieve.mockResolvedValue({
            id: "acct_1",
            charges_enabled: true,
            payouts_enabled: true,
            details_submitted: true,
            requirements: { currently_due: [], disabled_reason: null },
        });
        mockPrisma.store.update.mockResolvedValue({
            id: "store_1",
            stripeAccountId: "acct_1",
            stripeAccountStatus: "active",
        });

        const updated = await syncConnectedAccountFromStripe({
            id: "store_1",
            stripeAccountId: "acct_1",
            stripeAccountStatus: "pending",
        });
        expect(updated.stripeAccountStatus).toBe("active");
        expect(mockAccountsRetrieve).toHaveBeenCalledWith("acct_1");
        expect(mockRedisSet).toHaveBeenCalled();
    });

    it("returns existing store safely when Stripe API fails", async () => {
        mockAccountsRetrieve.mockRejectedValue(new Error("Stripe timeout"));
        const original = { id: "store_1", stripeAccountId: "acct_1", stripeAccountStatus: "pending" };

        const result = await syncConnectedAccountFromStripe(original);
        expect(result).toEqual(original);
        expect(mockPrisma.store.update).not.toHaveBeenCalled();
    });

    it("does NOT call Stripe for already-active, unlinked, or throttled stores", async () => {
        await syncConnectedAccountFromStripe({
            id: "store_active",
            stripeAccountId: "acct_active",
            stripeAccountStatus: "active",
        });
        await syncConnectedAccountFromStripe({
            id: "store_unlinked",
            stripeAccountId: null,
            stripeAccountStatus: "unlinked",
        });

        mockRedisGet.mockResolvedValueOnce("1"); // Recently synced
        await syncConnectedAccountFromStripe({
            id: "store_throttled",
            stripeAccountId: "acct_2",
            stripeAccountStatus: "pending",
        });

        expect(mockAccountsRetrieve).not.toHaveBeenCalled();
    });
});
