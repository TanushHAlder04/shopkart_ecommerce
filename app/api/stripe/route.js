import Stripe from "stripe";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { restoreStockInRedis } from "@/lib/inventory";
import { invalidateProductCache } from "@/lib/productCache";
import { recordAuditLog } from "@/lib/audit";
import {
    applyAccountUpdatedEvent,
    constructDualStripeEvent,
    syncConnectedAccountFromStripe,
} from "@/lib/stripeConnect";
import { computeSplitAmounts } from "@/lib/financials";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

export async function POST(request) {
    try {
        // Read raw body exactly once and verify against platform secret first, then Connect secret
        const body = await request.text();
        const sig = request.headers.get("stripe-signature");
        const { event, verifiedWith, error: verifyError } = constructDualStripeEvent(stripe, body, sig);
        if (verifyError || !event) {
            return NextResponse.json({ error: verifyError || "Invalid webhook signature" }, { status: 400 });
        }

        // Idempotency check: Ignore duplicate webhook deliveries
        const existingEvent = await prisma.stripeEvent.findUnique({
            where: { id: event.id }
        });
        if (existingEvent) {
            return NextResponse.json({ received: true, idempotent: true });
        }

        const handleSuccess = async (session) => {
            const { orderId, userId, appId } = session.metadata || {};
            if (appId !== 'ShopKart' || !orderId) return;

            const orderIdsArray = orderId.split(",");

            // Collect transfer data outside the transaction
            const pendingTransfers = [];

            // Update orders to paid inside a transaction, along with idempotency record
            await prisma.$transaction(async (tx) => {
                // Record the event inside the transaction so it only commits if everything succeeds
                await tx.stripeEvent.create({
                    data: { id: event.id }
                });

                for (const id of orderIdsArray) {
                    const existingOrder = await tx.order.findUnique({
                        where: { id },
                        include: { store: true }
                    });

                    // Defense in depth: skip if already paid (e.g. race condition)
                    if (!existingOrder || existingOrder.isPaid) continue;

                    const split = computeSplitAmounts(existingOrder.total);
                    const hasStripeAccount = Boolean(existingOrder.store?.stripeAccountId);
                    const initialTransferStatus = !hasStripeAccount
                        ? "skipped_unlinked"
                        : existingOrder.store.stripeAccountStatus === "active"
                            ? "pending"
                            : "skipped_not_active";

                    const order = await tx.order.update({
                        where: { id },
                        data: {
                            isPaid: true,
                            platformFee: split.platformFee,
                            vendorAmount: split.vendorAmount,
                            transferStatus: initialTransferStatus,
                            ...(session.payment_intent
                                ? { paymentIntentId: String(session.payment_intent) }
                                : {}),
                        },
                        include: { store: true }
                    });

                    // Collect transfer info — actual Stripe API call happens AFTER transaction commits
                    if (hasStripeAccount && split.vendorAmountCents > 0) {
                        pendingTransfers.push({
                            amount: split.vendorAmountCents,
                            currency: "usd",
                            destination: order.store.stripeAccountId,
                            transfer_group: `ORDER_${order.id}`,
                            orderId: order.id,
                            store: order.store,
                            paymentIntentId: session.payment_intent
                                ? String(session.payment_intent)
                                : null,
                        });
                    }
                }

                // Clear user's cart after successful payment (object shape, not array)
                if (userId) {
                    await tx.user.update({
                        where: { id: userId },
                        data: { cart: {} }
                    });
                }
            });

            // Retrieve source charge ID once (links transfer directly to incoming payment
            // so Separate Charges and Transfers succeeds even when available balance is $0)
            let sourceTransactionId = null;
            if (session.payment_intent && typeof stripe.paymentIntents?.retrieve === "function") {
                try {
                    const pi = await stripe.paymentIntents.retrieve(String(session.payment_intent));
                    if (pi?.latest_charge) {
                        sourceTransactionId =
                            typeof pi.latest_charge === "string"
                                ? pi.latest_charge
                                : pi.latest_charge.id;
                    }
                } catch (piErr) {
                    console.warn("Could not retrieve latest_charge for source_transaction:", piErr?.message);
                }
            }

            // Dispatch Stripe Connect transfers OUTSIDE the DB transaction
            for (const transfer of pendingTransfers) {
                try {
                    let storeRecord = transfer.store;
                    if (storeRecord?.stripeAccountStatus !== "active") {
                        storeRecord = await syncConnectedAccountFromStripe(storeRecord);
                    }

                    if (storeRecord?.stripeAccountStatus !== "active") {
                        await prisma.order.update?.({
                            where: { id: transfer.orderId },
                            data: {
                                transferStatus: "skipped_not_active",
                                transferError: `Store Stripe account status is ${storeRecord?.stripeAccountStatus || "unknown"}`,
                            },
                        });
                        continue;
                    }

                    const payload = {
                        amount: transfer.amount,
                        currency: transfer.currency,
                        destination: transfer.destination,
                        transfer_group: transfer.transfer_group,
                        ...(sourceTransactionId ? { source_transaction: sourceTransactionId } : {}),
                    };

                    const createdTransfer = await stripe.transfers.create(payload, {
                        idempotencyKey: `transfer_${transfer.orderId}`,
                    });

                    await prisma.order.update?.({
                        where: { id: transfer.orderId },
                        data: {
                            transferId: createdTransfer?.id || null,
                            transferStatus: "created",
                            transferError: null,
                        },
                    });

                    await recordAuditLog({
                        actorId: "stripe_webhook",
                        actorRole: "system",
                        action: "VENDOR_TRANSFER_CREATED",
                        resourceType: "Order",
                        resourceId: transfer.orderId,
                        details: {
                            storeId: transfer.store?.id,
                            transferId: createdTransfer?.id,
                            amountCents: transfer.amount,
                        },
                    });
                } catch (transferErr) {
                    const safeError = String(transferErr?.message || "Transfer failed").slice(0, 300);
                    console.error(`Failed vendor transfer for store ${transfer.store?.id}:`, safeError);

                    await prisma.order.update?.({
                        where: { id: transfer.orderId },
                        data: {
                            transferStatus: "failed",
                            transferError: safeError,
                        },
                    });

                    await recordAuditLog({
                        actorId: "stripe_webhook",
                        actorRole: "system",
                        action: "VENDOR_TRANSFER_FAILED",
                        resourceType: "Order",
                        resourceId: transfer.orderId,
                        details: {
                            storeId: transfer.store?.id,
                            error: safeError,
                        },
                    });
                }
            }

            await invalidateProductCache();
        };

        const handleFailureOrExpiry = async (session) => {
            const { orderId, appId } = session.metadata || {};
            if (appId !== 'ShopKart' || !orderId) return;

            const orderIdsArray = orderId.split(",");
            const itemsToRestore = [];

            await prisma.$transaction(async (tx) => {
                // Record the event inside the transaction for idempotency
                await tx.stripeEvent.create({
                    data: { id: event.id }
                });

                for (const id of orderIdsArray) {
                    const order = await tx.order.findUnique({
                        where: { id },
                        include: { orderItems: true }
                    });

                    if (order && !order.isPaid) {
                        // Restore integer product inventory atomically
                        for (const item of order.orderItems) {
                            await tx.product.update({
                                where: { id: item.productId },
                                data: {
                                    stockQuantity: { increment: item.quantity },
                                    inStock: true
                                }
                            });
                            itemsToRestore.push({
                                productId: item.productId,
                                quantity: item.quantity,
                            });
                        }
                        // Remove un-paid expired order
                        await tx.order.delete({
                            where: { id }
                        });
                    }
                }
            });

            if (itemsToRestore.length > 0) {
                await Promise.all([
                    ...itemsToRestore.map((item) =>
                        restoreStockInRedis(item.productId, item.quantity)
                    ),
                    invalidateProductCache(),
                    recordAuditLog({
                        actorId: "stripe_webhook",
                        actorRole: "system",
                        action: "ORDER_EXPIRED_STOCK_RESTORED",
                        resourceType: "Order",
                        resourceId: orderId,
                        details: {
                            eventType: event.type,
                            restoredItems: itemsToRestore,
                        },
                    }),
                ]);
            }
        };

        switch (event.type) {
            // 1b: Only handle checkout.session.completed for success — NOT payment_intent.succeeded
            case "checkout.session.completed": {
                const session = event.data.object;
                await handleSuccess(session);
                break;
            }

            case "payment_intent.succeeded": {
                // Intentionally ignored — checkout.session.completed is the canonical success event.
                // Processing both causes double transfers.
                console.log("payment_intent.succeeded received — skipping (handled via checkout.session.completed)");
                // Still record the event to prevent future re-processing attempts
                await prisma.stripeEvent.create({ data: { id: event.id } }).catch(() => {});
                break;
            }

            case "checkout.session.expired":
            case "checkout.session.async_payment_failed":
            case "payment_intent.payment_failed": {
                const sessionOrIntent = event.data.object;
                if (sessionOrIntent.object === "checkout.session") {
                    await handleFailureOrExpiry(sessionOrIntent);
                } else {
                    const sessions = await stripe.checkout.sessions.list({
                        payment_intent: sessionOrIntent.id
                    });
                    if (sessions.data.length > 0) {
                        await handleFailureOrExpiry(sessions.data[0]);
                    }
                }
                break;
            }

            case "account.updated": {
                let syncResult = null;
                await prisma.$transaction(async (tx) => {
                    await tx.stripeEvent.create({ data: { id: event.id } });
                    syncResult = await applyAccountUpdatedEvent(event, tx);
                });

                if (syncResult?.updated) {
                    await recordAuditLog({
                        actorId: verifiedWith === "connect" ? "stripe_connect_webhook" : "stripe_webhook",
                        actorRole: "system",
                        action: "STORE_STRIPE_STATUS_SYNCED",
                        resourceType: "Store",
                        resourceId: syncResult.storeId,
                        details: {
                            previousStatus: syncResult.previousStatus,
                            newStatus: syncResult.status,
                            source: verifiedWith === "connect" ? "connect_webhook" : "platform_webhook",
                            hasEventAccount: Boolean(event.account),
                        },
                    });
                }
                break;
            }

            case "transfer.failed": {
                const transfer = event.data.object;
                await prisma.$transaction(async (tx) => {
                    await tx.stripeEvent.create({ data: { id: event.id } });
                    if (transfer?.id) {
                        await tx.order.updateMany({
                            where: { transferId: transfer.id },
                            data: {
                                transferStatus: "failed",
                                transferError: "Transfer failed in Stripe",
                            },
                        });
                    }
                });
                break;
            }

            case "transfer.created": {
                const transfer = event.data.object;
                await prisma.$transaction(async (tx) => {
                    await tx.stripeEvent.create({ data: { id: event.id } });
                    if (transfer?.id) {
                        await tx.order.updateMany({
                            where: { transferId: transfer.id },
                            data: { transferStatus: "created", transferError: null },
                        });
                    }
                });
                break;
            }

            case "charge.refunded": {
                const charge = event.data.object;
                const paymentIntentId =
                    typeof charge?.payment_intent === "string"
                        ? charge.payment_intent
                        : charge?.payment_intent?.id;
                const isFullRefund =
                    Number(charge?.amount_refunded || 0) >= Number(charge?.amount || 0) &&
                    Number(charge?.amount || 0) > 0;
                const refundStatus = isFullRefund ? "succeeded" : "partially_refunded";

                await prisma.$transaction(async (tx) => {
                    await tx.stripeEvent.create({ data: { id: event.id } });
                    if (paymentIntentId) {
                        await tx.order.updateMany({
                            where: { paymentIntentId },
                            data: { refundStatus },
                        });
                    }
                });
                break;
            }

            default:
                // Record unsupported event IDs safely to avoid redundant retries
                await prisma.stripeEvent.create({ data: { id: event.id } }).catch(() => {});
                console.log('Unhandled event type:', event.type);
                break;
        }

        return NextResponse.json({ received: true });
    } catch (error) {
        console.error("Webhook processing error:", error?.message || "Unexpected webhook error");
        return NextResponse.json({ error: "Webhook processing failed" }, { status: 400 });
    }
}