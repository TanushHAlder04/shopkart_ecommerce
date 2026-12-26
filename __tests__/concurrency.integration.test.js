/**
 * Real Concurrency & DB Integrity Integration Tests (Dedicated Test PostgreSQL + Optional Upstash Redis)
 *
 * SAFETY: Never runs against production by default.
 * Run explicitly against a dedicated TEST database:
 *   RUN_INTEGRATION_TESTS=true DATABASE_URL="postgresql://..." npm run test:concurrency
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { reserveStockInRedis, restoreStockInRedis, syncStockToRedis } from "@/lib/inventory";
import { redis } from "@/lib/redis";

const shouldRun = process.env.RUN_INTEGRATION_TESTS === "true";

describe.skipIf(!shouldRun)("Concurrency & Database Integrity Integration Tests", () => {
    const suffix = Date.now();
    const testUserId = `test_user_conc_${suffix}`;
    const testStoreId = `test_store_conc_${suffix}`;
    const testAddressId = `test_addr_conc_${suffix}`;
    const testProductId = `test_prod_conc_${suffix}`;
    const rollbackProductId = `test_prod_rb_${suffix}`;

    beforeAll(async () => {
        if (!shouldRun) return;
        if (process.env.NODE_ENV === "production" && process.env.ALLOW_TEST_DB !== "true") {
            throw new Error("Refusing to run integration tests with NODE_ENV=production");
        }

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
                username: `conc_${suffix}`,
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
        await prisma.product.create({
            data: {
                id: rollbackProductId,
                name: "Rollback Test Product",
                description: "Verifies transaction rollback preserves stock",
                mrp: 50,
                price: 40,
                images: ["https://example.com/rb.jpg"],
                category: "Electronics",
                inStock: true,
                stockQuantity: 5,
                storeId: testStoreId,
            },
        });
        await redis.ping(); // fails here if Redis is unreachable
        await syncStockToRedis(testProductId, 1);
        expect(Number(await redis.get(`inventory:stock:${testProductId}`))).toBe(1);
    });

    afterAll(async () => {
        if (!shouldRun) return;
        await prisma.rating.deleteMany({ where: { userId: testUserId } });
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

    it("allows exactly 1 of 10 simultaneous checkouts (Redis Lua + Postgres FOR UPDATE) when stockQuantity = 1", async () => {
        const attemptPurchase = async () => {
            const redisRes = await reserveStockInRedis(testProductId, 1);
            if (!redisRes.reserved && !redisRes.fallback) {
                throw new Error("Insufficient stock in Redis");
            }
            try {
                return await prisma.$transaction(async (tx) => {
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
                }, { maxWait: 10000, timeout: 15000 });
            } catch (err) {
                if (redisRes.reserved) {
                    await restoreStockInRedis(testProductId, 1);
                }
                throw err;
            }
        };

        const results = await Promise.allSettled(
            Array.from({ length: 10 }, () => attemptPurchase())
        );

        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(results.filter((r) => r.status === "rejected")).toHaveLength(9);

        const finalProduct = await prisma.product.findUnique({
            where: { id: testProductId },
            select: { stockQuantity: true, inStock: true },
        });
        expect(finalProduct).toEqual({ stockQuantity: 0, inStock: false });
    }, 30000);

    it("rejects negative stockQuantity at the PostgreSQL CHECK constraint level", async () => {
        await expect(
            prisma.product.update({
                where: { id: rollbackProductId },
                data: { stockQuantity: -1 },
            })
        ).rejects.toThrow();
    });

    it("rolls back stock decrements cleanly when a transaction fails mid-way", async () => {
        await expect(
            prisma.$transaction(async (tx) => {
                await tx.product.update({
                    where: { id: rollbackProductId },
                    data: { stockQuantity: { decrement: 2 } },
                });
                throw new Error("Simulated failure after stock decrement");
            }, { maxWait: 10000, timeout: 15000 })
        ).rejects.toThrow("Simulated failure");

        const product = await prisma.product.findUnique({
            where: { id: rollbackProductId },
            select: { stockQuantity: true },
        });
        expect(product.stockQuantity).toBe(5);
    }, 30000);
});
