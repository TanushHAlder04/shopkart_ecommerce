import Stripe from "stripe";
import { recordAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";

const ACCOUNT_SYNC_COOLDOWN_SECONDS = 60;
const ACCOUNT_SYNC_KEY_PREFIX = "stripe:account_sync:";

/**
 * Maps a Stripe Connect Account object into ShopKart's local `Store.stripeAccountStatus`.
 *
 * Preserves existing conventions:
 * - "unlinked": no Stripe account attached
 * - "pending": onboarding incomplete or outstanding `requirements.currently_due`
 * - "active": charges_enabled && payouts_enabled && details_submitted && no due/disabled reasons
 * - "restricted": account disabled/restricted via `requirements.disabled_reason`
 */
export function mapStripeAccountStatus(account) {
    if (!account || !account.id) {
        return "unlinked";
    }

    if (account.requirements?.disabled_reason) {
        return "restricted";
    }

    const currentlyDue = account.requirements?.currently_due;
    if (Array.isArray(currentlyDue) && currentlyDue.length > 0) {
        return "pending";
    }

    if (account.charges_enabled && account.payouts_enabled && account.details_submitted) {
        return "active";
    }

    return "pending";
}

/**
 * Verifies a Stripe webhook payload against `STRIPE_WEBHOOK_SECRET` first,
 * then falls back to `STRIPE_CONNECT_WEBHOOK_SECRET` when two Stripe Snapshot
 * webhook destinations share the same `/api/stripe` endpoint.
 * Never logs signing secrets or raw payload data.
 */
export function constructDualStripeEvent(stripeClient, rawBody, signature) {
    if (!signature) {
        return { event: null, verifiedWith: null, error: "Missing stripe-signature header" };
    }

    const secrets = [
        { name: "platform", value: process.env.STRIPE_WEBHOOK_SECRET },
        { name: "connect", value: process.env.STRIPE_CONNECT_WEBHOOK_SECRET },
    ].filter((entry) => Boolean(entry.value));

    if (secrets.length === 0) {
        return { event: null, verifiedWith: null, error: "Webhook signing secret is not configured" };
    }

    for (const secret of secrets) {
        try {
            const event = stripeClient.webhooks.constructEvent(rawBody, signature, secret.value);
            return { event, verifiedWith: secret.name, error: null };
        } catch {
            // Try next configured signing secret
        }
    }

    return { event: null, verifiedWith: null, error: "Invalid webhook signature" };
}

/**
 * Processes a Stripe `account.updated` event inside an existing Prisma transaction.
 * Safely ignores unknown/unmatched connected accounts without crashing the webhook.
 */
export async function applyAccountUpdatedEvent(event, tx) {
    const account = event?.data?.object;
    const stripeAccountId = account?.id || event?.account;

    if (!stripeAccountId || typeof stripeAccountId !== "string") {
        return { updated: false, reason: "missing_account_id" };
    }

    const store = await tx.store.findFirst({
        where: { stripeAccountId },
        select: { id: true, stripeAccountStatus: true, stripeAccountId: true },
    });

    if (!store) {
        return { updated: false, reason: "store_not_found", stripeAccountId };
    }

    const nextStatus = mapStripeAccountStatus(account);
    if (store.stripeAccountStatus === nextStatus) {
        return { updated: false, reason: "unchanged", storeId: store.id, status: nextStatus };
    }

    await tx.store.update({
        where: { id: store.id },
        data: { stripeAccountStatus: nextStatus },
    });

    return {
        updated: true,
        storeId: store.id,
        previousStatus: store.stripeAccountStatus,
        status: nextStatus,
    };
}

/**
 * Safe, throttled Stripe API retrieval fallback for seller dashboard loading.
 * - Only retrieves when `stripeAccountId` exists and local status is `"pending"` (unless `force: true`).
 * - Throttled via Upstash Redis (`60s` TTL) to avoid unnecessary Stripe calls on every request.
 * - Never throws on Stripe outages so the seller dashboard stays usable.
 */
export async function syncConnectedAccountFromStripe(store, { force = false } = {}) {
    if (!store?.id || !store?.stripeAccountId) {
        return store;
    }

    if (!force && store.stripeAccountStatus !== "pending") {
        return store;
    }

    if (!process.env.STRIPE_SECRET_KEY) {
        return store;
    }

    const throttleKey = `${ACCOUNT_SYNC_KEY_PREFIX}${store.id}`;
    if (!force && redis) {
        try {
            const recentlySynced = await redis.get(throttleKey);
            if (recentlySynced) {
                return store;
            }
        } catch (err) {
            console.warn("Redis sync throttle read warning:", err?.message || err);
        }
    }

    try {
        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
        const account = await stripe.accounts.retrieve(store.stripeAccountId);
        const nextStatus = mapStripeAccountStatus(account);

        if (redis) {
            await redis
                .set(throttleKey, "1", { ex: ACCOUNT_SYNC_COOLDOWN_SECONDS })
                .catch(() => {});
        }

        if (nextStatus !== store.stripeAccountStatus) {
            const updatedStore = await prisma.store.update({
                where: { id: store.id },
                data: { stripeAccountStatus: nextStatus },
            });

            await recordAuditLog({
                actorId: "stripe_account_sync",
                actorRole: "system",
                action: "STORE_STRIPE_STATUS_SYNCED",
                resourceType: "Store",
                resourceId: store.id,
                details: {
                    previousStatus: store.stripeAccountStatus,
                    newStatus: nextStatus,
                    source: "api_fallback",
                },
            });

            return updatedStore;
        }

        return store;
    } catch (error) {
        console.warn(
            `Stripe account fallback sync failed for store ${store.id}:`,
            error?.message || "Unknown Stripe error"
        );
        return store;
    }
}
