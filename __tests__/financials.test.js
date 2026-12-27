import { describe, it, expect } from "vitest";
import { computeSplitAmounts, computeFinancialSummary } from "@/lib/financials";

describe("Financial Calculations & Dashboard Consistency (lib/financials)", () => {
    it("splits order totals in integer cents with zero rounding drift", () => {
        const split = computeSplitAmounts(99.99);
        expect(split.platformFeeCents + split.vendorAmountCents).toBe(split.totalCents);
        expect(split.platformFee).toBe(10);
        expect(split.vendorAmount).toBe(89.99);
    });

    it("summarizes gross sales, refunds, net sales, commission, vendor earnings, and transfer states", () => {
        const summary = computeFinancialSummary([
            // Active paid Stripe order with transfer created
            {
                total: 100,
                paymentMethod: "STRIPE",
                isPaid: true,
                status: "DELIVERED",
                platformFee: 10,
                vendorAmount: 90,
                transferStatus: "created",
                refundStatus: null,
            },
            // Active paid Stripe order with transfer pending (legacy row without persisted split)
            {
                total: 50,
                paymentMethod: "STRIPE",
                isPaid: true,
                status: "PROCESSING",
                platformFee: 0,
                vendorAmount: 0,
                transferStatus: "pending",
                refundStatus: null,
            },
            // Active paid Stripe order with failed transfer
            {
                total: 20,
                paymentMethod: "STRIPE",
                isPaid: true,
                status: "SHIPPED",
                platformFee: 2,
                vendorAmount: 18,
                transferStatus: "failed",
                refundStatus: null,
            },
            // Active COD order (counts in grossSales/netSales, no Stripe commission/transfer)
            {
                total: 40,
                paymentMethod: "COD",
                isPaid: false,
                status: "ORDER_PLACED",
                platformFee: 0,
                vendorAmount: 0,
                transferStatus: "pending",
                refundStatus: null,
            },
            // Refunded / cancelled Stripe order
            {
                total: 30,
                paymentMethod: "STRIPE",
                isPaid: true,
                status: "CANCELLED",
                platformFee: 3,
                vendorAmount: 27,
                transferStatus: "reversed",
                refundStatus: "succeeded",
            },
        ]);

        expect(summary.totalOrders).toBe(4);
        expect(summary.grossSales).toBe(210);
        expect(summary.totalRefunds).toBe(30);
        expect(summary.netSales).toBe(180);
        expect(summary.platformCommission).toBe(17); // 10 + 5 (fallback) + 2
        expect(summary.vendorEarnings).toBe(153); // 90 + 45 (fallback) + 18
        expect(summary.totalTransferred).toBe(90);
        expect(summary.pendingTransferAmount).toBe(45);
        expect(summary.pendingTransfersCount).toBe(1);
        expect(summary.failedTransfersCount).toBe(1);
        expect(summary.reversedTransfersCount).toBe(1);
    });
});
