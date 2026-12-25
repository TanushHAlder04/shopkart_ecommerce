/**
 * Centralized server-side checkout pricing module.
 *
 * Tax Note (Documented Assumption):
 * ShopKart does not currently have regional/jurisdictional tax rules configured
 * (e.g., Stripe Tax or per-state/country VAT/GST tables). To avoid introducing
 * arbitrary hardcoded tax rates, `taxRate` defaults to `0` and `taxAmount` is
 * stored explicitly on every `Order` so a real tax engine (like Stripe Tax or
 * a DB tax-rate table) can be plugged in without schema changes.
 */

export const DEFAULT_SHIPPING_FEE = 5.0;
export const DEFAULT_TAX_RATE = 0;

/**
 * Merges duplicate product IDs in the cart and sorts deterministically
 * to prevent lock-ordering deadlocks during concurrent PostgreSQL checkouts.
 */
export function normalizeCartItems(rawItems) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        return { error: "Cart is empty" };
    }

    const merged = new Map();
    for (const item of rawItems) {
        const id = typeof item?.id === "string" ? item.id.trim() : "";
        const qty = Number(item?.quantity);
        if (!id || !Number.isInteger(qty) || qty <= 0) {
            return { error: "Invalid cart item or quantity" };
        }
        merged.set(id, (merged.get(id) || 0) + qty);
    }

    const items = Array.from(merged.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, quantity]) => ({ id, quantity }));

    return { items };
}

/**
 * Calculates authoritative server-side totals for a single store's order.
 * Never trusts client-provided prices, discounts, shipping, or totals.
 */
export function calculateOrderBreakdown({
    items,
    coupon = null,
    isPlusMember = false,
    applyShippingFee = true,
    taxRate = DEFAULT_TAX_RATE,
}) {
    const round = (num) => parseFloat(Number(num).toFixed(2));

    const subtotal = round(
        items.reduce((acc, item) => acc + Number(item.price) * Number(item.quantity), 0)
    );

    let discountAmount = 0;
    if (coupon && Number.isFinite(Number(coupon.discount)) && Number(coupon.discount) > 0) {
        const pct = Math.min(Number(coupon.discount), 100);
        discountAmount = round((subtotal * pct) / 100);
    }

    // Clamp discount so discounted subtotal is never negative
    discountAmount = Math.min(discountAmount, subtotal);
    const taxableBase = Math.max(0, subtotal - discountAmount);

    const shippingFee =
        !isPlusMember && applyShippingFee ? round(DEFAULT_SHIPPING_FEE) : 0;

    const safeTaxRate = Number.isFinite(Number(taxRate)) && Number(taxRate) > 0 ? Number(taxRate) : 0;
    const taxAmount = round(taxableBase * safeTaxRate);

    const total = Math.max(0, round(taxableBase + shippingFee + taxAmount));

    return {
        subtotal,
        discountAmount,
        shippingFee,
        taxAmount,
        total,
    };
}
