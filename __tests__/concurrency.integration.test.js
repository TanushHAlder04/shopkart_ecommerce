/**
 * Real Concurrency Integration Tests (Dedicated Test PostgreSQL + Optional Upstash Redis)
 *
 * Run explicitly against a dedicated TEST database (never production):
 *   RUN_INTEGRATION_TESTS=true DATABASE_URL="postgresql://..." npm test -- __tests__/concurrency.integration.test.js
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { syncStockToRedis } from "@/lib/inventory";
import { redis } from "@/lib/redis";

const shouldRun = process.env.RUN_INTEGRATION_TESTS === "true";

describe.skipIf(!shouldRun)("Concurrency Integration Tests (PostgreSQL + Redis)", () => {
    const testUserId = `test_user_conc_${Date.now()}`;
    const testStoreId = `test_store_conc_${Date.now()}`;
    const testAddressId = `test_addr_conc_${Date.now()}`;
    const testProductId = `test_prod_conc_${Date.now()}`;

    beforeAll(async () => {
        await prisma.user.create({
            data: {
                id: testUserId,
                name: "Concurrency Tester",
                email: `${testUserId}@example.com`,
                image: "https://example.com/avatar.png",
            },
        });
        await prisma.store.create({
            data: {
                id: testStoreId,
                userId: testUserId,
                name: "Concurrency Store",
                description: "Test store",
                username: `conc_${Date.now()}`,
                address: "123 Test St",
                status: "approved",
                isActive: true,
                logo: "https://example.com/logo.png",
                email: `${testStoreId}@example.com`,
                contact: "555-0000",
            },
        });
        await prisma.address.create({
            data: {
                id: testAddressId,
                userId: testUserId,
                name: "Tester",
                email: `${testUserId}@example.com`,
                street: "123 Test St",
                city: "Austin",
                state: "TX",
                zip: "78701",
                country: "US",
                phone: "555-0000",
            },
        });
        await prisma.product.create({
            data: {
                id: testProductId,
                name: "Last Item In Stock",
                description: "Only one unit available for concurrency test",
                mrp: 100,
                price: 80,
                images: ["https://example.com/item.jpg"],
                category: "Electronics",
                inStock: true,
                stockQuantity: 1,
                storeId: testStoreId,
            },
        });
        await syncStockToRedis(testProductId, 1);
    });

    afterAll(async () => {
        await prisma.order.deleteMany({ where: { storeId: testStoreId } });
        await prisma.product.deleteMany({ where: { storeId: testStoreId } });
        await prisma.address.deleteMany({ where: { id: testAddressId } });
        await prisma.store.deleteMany({ where: { id: testStoreId } });
        await prisma.user.deleteMany({ where: { id: testUserId } });
        if (redis) {
            await redis.del(`inventory:stock:${testProductId}`).catch(() => {});
        }
        await prisma.$disconnect();
    });

    it("allows exactly 1 of 10 simultaneous PostgreSQL checkout transactions to succeed when stockQuantity = 1", async () => {
        const attemptPurchase = async () => {
            return prisma.$transaction(async (tx) => {
                const locked = await tx.$queryRaw`
                    SELECT "id", "stockQuantity", "inStock"
                    FROM "Product"
                    WHERE "id" = ${testProductId}
                    FOR UPDATE
                `;
                const product = locked[0];
                if (!product || !product.inStock || product.stockQuantity < 1) {
                    throw new Error("Out of stock");
                }
                const remaining = product.stockQuantity - 1;
                await tx.product.update({
                    where: { id: testProductId },
                    data: { stockQuantity: remaining, inStock: remaining > 0 },
                });
                return tx.order.create({
                    data: {
                        userId: testUserId,
                        storeId: testStoreId,
                        addressId: testAddressId,
                        subtotal: 80,
                        discountAmount: 0,
                        shippingFee: 5,
                        taxAmount: 0,
                        total: 85,
                        paymentMethod: "COD",
                        orderItems: {
                            create: [{ productId: testProductId, quantity: 1, price: 80 }],
                        },
                    },
                });
            });
        };

        const results = await Promise.allSettled(
            Array.from({ length: 10 }, () => attemptPurchase())
        );

        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r) => r.status === "rejected");

        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(9);

        const finalProduct = await prisma.product.findUnique({
            where: { id: testProductId },
            select: { stockQuantity: true, inStock: true },
        });
        expect(finalProduct).toEqual({ stockQuantity: 0, inStock: false });
    });
});
