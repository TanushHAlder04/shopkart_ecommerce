import Stripe from "stripe";
import { NextResponse } from "next/server";
import { recordAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { applyAccountUpdatedEvent } from "@/lib/stripeConnect";

/**
 * Dedicated Stripe Connect webhook endpoint for connected-account events (`account.updated`).
 * Strictly verifies signatures against `STRIPE_CONNECT_WEBHOOK_SECRET` (never shares
 * the platform checkout signing secret implicitly).
 */
export async function POST(request) {
    try {
        const webhookSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
        if (!webhookSecret) {
            console.error("STRIPE_CONNECT_WEBHOOK_SECRET is not configured");
            return NextResponse.json(
                { error: "Connect webhook secret is not configured" },
                { status: 500 }
            );
        }

        const body = await request.text();
        const sig = request.headers.get("stripe-signature");
        if (!sig) {
            return NextResponse.json({ error: "Missing stripe-signature header" }, { status: 400 });
        }

        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
        const event = stripe.webhooks.constructEvent(body, sig, webhookSecret);

        // Idempotency check
        const existingEvent = await prisma.stripeEvent.findUnique({
            where: { id: event.id },
        });
        if (existingEvent) {
            return NextResponse.json({ received: true, idempotent: true });
        }

        if (event.type === "account.updated") {
            let syncResult = null;
            await prisma.$transaction(async (tx) => {
                await tx.stripeEvent.create({ data: { id: event.id } });
                syncResult = await applyAccountUpdatedEvent(event, tx);
            });

            if (syncResult?.updated) {
                await recordAuditLog({
                    actorId: "stripe_connect_webhook",
                    actorRole: "system",
                    action: "STORE_STRIPE_STATUS_SYNCED",
                    resourceType: "Store",
                    resourceId: syncResult.storeId,
                    details: {
                        previousStatus: syncResult.previousStatus,
                        newStatus: syncResult.status,
                        source: "connect_webhook",
                    },
                });
            }

            return NextResponse.json({
                received: true,
                ...(syncResult?.reason === "store_not_found" ? { skipped: true } : {}),
            });
        }

        // Record unhandled Connect event IDs to prevent duplicate retries
        await prisma.stripeEvent.create({ data: { id: event.id } }).catch(() => {});
        return NextResponse.json({ received: true, ignored: true });
    } catch (error) {
        console.error("Stripe Connect webhook error:", error?.message || "Verification failed");
        return NextResponse.json({ error: "Invalid webhook request" }, { status: 400 });
    }
}
