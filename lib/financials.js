export const PLATFORM_COMMISSION_RATE = 0.10; // 10% platform commission

/**
 * Calculates platform commission and vendor payable amounts using integer minor units (cents).
 * Guarantees platformFeeCents + vendorAmountCents === totalCents with zero rounding drift.
 */
export function computeSplitAmounts(orderTotal, commissionRate = PLATFORM_COMMISSION_RATE) {
    const totalCents = Math.max(0, Math.round(Number(orderTotal || 0) * 100));
    const platformFeeCents = Math.round(totalCents * commissionRate);
    const vendorAmountCents = Math.max(0, totalCents - platformFeeCents);

    return {
        totalCents,
        platformFeeCents,
        vendorAmountCents,
        platformFee: parseFloat((platformFeeCents / 100).toFixed(2)),
        vendorAmount: parseFloat((vendorAmountCents / 100).toFixed(2)),
    };
}

function centsToDollars(cents) {
    return parseFloat((cents / 100).toFixed(2));
}

/**
 * Computes consistent, auditable financial metrics in integer cents for both
 * Admin (platform-wide) and Store (store-scoped) dashboards.
 *
 * Financial definitions:
 * - Gross Sales: all COD or paid Stripe orders (excluding CANCELLED).
 * - Refunds: paid Stripe orders that are CANCELLED or have refundStatus succeeded/partially_refunded.
 * - Net Sales: max(0, Gross Sales - Refunds).
 * - Platform Commission / Vendor Earnings: computed across active (non-cancelled, non-refunded)
 *   paid Stripe orders using persisted ledger fields (falling back to 10%/90% for legacy rows).
 * - Transferred to Connect: ONLY orders where Stripe confirmed `transferStatus === "created"`.
 *   Note: A Connect transfer moves funds to the vendor's Stripe balance, NOT a completed bank payout.
 */
export function computeFinancialSummary(orders = []) {
    let grossCents = 0;
    let refundCents = 0;
    let commissionCents = 0;
    let vendorEarningsCents = 0;
    let transferredCents = 0;
    let pendingTransferCents = 0;

    let activeOrdersCount = 0;
    let pendingTransfersCount = 0;
    let failedTransfersCount = 0;
    let reversedTransfersCount = 0;

    for (const order of orders) {
        const isPaidStripe = order.paymentMethod === "STRIPE" && Boolean(order.isPaid);
        const isCod = order.paymentMethod === "COD";
        const isCancelled = order.status === "CANCELLED";
        const isRefunded =
            order.refundStatus === "succeeded" ||
            order.refundStatus === "refunded" ||
            order.transferStatus === "reversed";

        const totalCents = Math.max(0, Math.round(Number(order.total || 0) * 100));

        if ((isPaidStripe || isCod) && !isCancelled) {
            activeOrdersCount += 1;
            grossCents += totalCents;
        }

        if (isPaidStripe && (isCancelled || isRefunded)) {
            refundCents += totalCents;
        }

        if (order.transferStatus === "reversed") {
            reversedTransfersCount += 1;
        }
        if (order.transferStatus === "failed") {
            failedTransfersCount += 1;
        }

        // Only count platform commission & vendor net earnings on active, paid Stripe orders
        if (isPaidStripe && !isCancelled && !isRefunded) {
            const hasPersistedSplit =
                Number(order.platformFee || 0) > 0 || Number(order.vendorAmount || 0) > 0;

            const feeCents = hasPersistedSplit
                ? Math.max(0, Math.round(Number(order.platformFee || 0) * 100))
                : computeSplitAmounts(order.total).platformFeeCents;
            const vendorCents = hasPersistedSplit
                ? Math.max(0, Math.round(Number(order.vendorAmount || 0) * 100))
                : computeSplitAmounts(order.total).vendorAmountCents;

            commissionCents += feeCents;
            vendorEarningsCents += vendorCents;

            if (order.transferStatus === "created") {
                transferredCents += vendorCents;
            } else if (
                order.transferStatus === "pending" ||
                order.transferStatus === "skipped_not_active" ||
                order.transferStatus === "skipped_unlinked"
            ) {
                pendingTransfersCount += 1;
                pendingTransferCents += vendorCents;
            }
        }
    }

    const netSalesCents = Math.max(0, grossCents - refundCents);

    return {
        totalOrders: activeOrdersCount,
        grossSales: centsToDollars(grossCents),
        totalRefunds: centsToDollars(refundCents),
        netSales: centsToDollars(netSalesCents),
        platformCommission: centsToDollars(commissionCents),
        vendorEarnings: centsToDollars(vendorEarningsCents),
        totalTransferred: centsToDollars(transferredCents),
        pendingTransferAmount: centsToDollars(pendingTransferCents),
        pendingTransfersCount,
        failedTransfersCount,
        reversedTransfersCount,
    };
}
