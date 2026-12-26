import { describe, it, expect, vi, beforeEach } from "vitest";

const {
    mockAuth,
    mockAuthSeller,
    mockRedisEval,
    mockRedisGet,
    mockRedisSet,
    mockRedisIncr,
    mockRedisExists,
    mockRedisIncrby,
    mockRedisExpire,
    mockRedisDel,
    mockPrisma,
    mockImageKitList,
    mockImageKitDelete,
} = vi.hoisted(() => ({
    mockAuth: vi.fn(),
    mockAuthSeller: vi.fn(),
    mockRedisEval: vi.fn(),
    mockRedisGet: vi.fn(),
    mockRedisSet: vi.fn(),
    mockRedisIncr: vi.fn(),
    mockRedisExists: vi.fn(),
    mockRedisIncrby: vi.fn(),
    mockRedisExpire: vi.fn(),
    mockRedisDel: vi.fn(),
    mockImageKitList: vi.fn(),
    mockImageKitDelete: vi.fn(),
    mockPrisma: {
        product: {
            findFirst: vi.fn(),
            findMany: vi.fn(),
            count: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            delete: vi.fn(),
        },
        orderItem: {
            count: vi.fn(),
        },
        auditLog: {
            create: vi.fn(),
        },
        $queryRaw: vi.fn(),
        $executeRaw: vi.fn(),
        $transaction: vi.fn(),
    },
}));

vi.mock("@clerk/nextjs/server", () => ({
    auth: (...args) => mockAuth(...args),
}));

vi.mock("@/middlewares/authSeller", () => ({
    default: (...args) => mockAuthSeller(...args),
}));

vi.mock("@/lib/redis", () => ({
    redis: {
        eval: (...args) => mockRedisEval(...args),
        get: (...args) => mockRedisGet(...args),
        set: (...args) => mockRedisSet(...args),
        incr: (...args) => mockRedisIncr(...args),
        exists: (...args) => mockRedisExists(...args),
        incrby: (...args) => mockRedisIncrby(...args),
        expire: (...args) => mockRedisExpire(...args),
        del: (...args) => mockRedisDel(...args),
    },
}));

vi.mock("@/lib/prisma", () => ({
    prisma: mockPrisma,
}));

vi.mock("@/configs/imagekit", () => ({
    default: {
        files: {
            list: (...args) => mockImageKitList(...args),
            delete: (...args) => mockImageKitDelete(...args),
        },
        helper: {
            buildSrc: vi.fn(() => "https://ik.imagekit.io/demo/tr:w-512/products/test.jpg"),
        },
    },
    toFile: vi.fn(),
}));

import {
    validateProductInput,
    parseProductQueryParams,
    MAX_PAGE_SIZE,
} from "@/lib/productValidation";
import { reserveStockInRedis, restoreStockInRedis } from "@/lib/inventory";
import { invalidateProductCache } from "@/lib/productCache";
import { cleanupUnusedImages } from "@/lib/imagekit";
import { recordAuditLog } from "@/lib/audit";
import { GET as getProducts } from "@/app/api/products/route";
import {
    PATCH as patchStoreProduct,
    DELETE as deleteStoreProduct,
} from "@/app/api/store/product/route";
import { POST as toggleStock } from "@/app/api/store/stock-toggle/route";

describe("Product Validation & Query Param Parsing", () => {
    it("accepts valid product input and rejects invalid price/MRP/category/stock", () => {
        const ok = validateProductInput({
            name: "Wireless Headphones",
            description: "High quality noise cancelling headphones.",
            mrp: 120,
            price: 99.99,
            category: "Electronics",
            stockQuantity: 15,
        });
        expect(ok.valid).toBe(true);
        expect(ok.data.stockQuantity).toBe(15);

        const badMrp = validateProductInput({
            name: "Bad Product",
            description: "Valid description here.",
            mrp: 50,
            price: 100,
            category: "Electronics",
            stockQuantity: 5,
        });
        expect(badMrp.valid).toBe(false);
        expect(badMrp.error).toMatch(/MRP/i);

        const badStock = validateProductInput({
            name: "Bad Stock",
            description: "Valid description here.",
            mrp: 100,
            price: 80,
            category: "Electronics",
            stockQuantity: -2,
        });
        expect(badStock.valid).toBe(false);

        const badCat = validateProductInput({
            name: "Bad Cat",
            description: "Valid description here.",
            mrp: 100,
            price: 80,
            category: "InvalidCategory",
            stockQuantity: 2,
        });
        expect(badCat.valid).toBe(false);
    });

    it("caps limit at MAX_PAGE_SIZE and validates min/max price", () => {
        const parsed = parseProductQueryParams(
            new URLSearchParams({
                category: "Electronics",
                minPrice: "10",
                maxPrice: "200",
                sort: "price_asc",
                page: "2",
                limit: "999",
            })
        );
        expect(parsed.valid).toBe(true);
        expect(parsed.params.limit).toBe(MAX_PAGE_SIZE);
        expect(parsed.params.page).toBe(2);
        expect(parsed.params.skip).toBe(MAX_PAGE_SIZE);

        const invalidRange = parseProductQueryParams(
            new URLSearchParams({ minPrice: "200", maxPrice: "50" })
        );
        expect(invalidRange.valid).toBe(false);
    });
});

describe("Redis Atomic Inventory & Fallback", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("reserves stock atomically via Lua script", async () => {
        mockRedisEval.mockResolvedValue(7);
        const res = await reserveStockInRedis("prod_1", 3);
        expect(res).toEqual({ reserved: true, remaining: 7 });
    });

    it("blocks overselling when Redis Lua reports insufficient stock", async () => {
        mockRedisEval.mockResolvedValue(-1);
        const res = await reserveStockInRedis("prod_1", 10);
        expect(res).toEqual({ reserved: false, fallback: false, reason: "insufficient_stock" });
    });

    it("falls back safely to PostgreSQL when Redis throws an error", async () => {
        mockRedisEval.mockRejectedValue(new Error("ECONNREFUSED"));
        const res = await reserveStockInRedis("prod_1", 1);
        expect(res).toEqual({ reserved: false, fallback: true, reason: "redis_error" });
    });

    it("restores stock in Redis only when key exists", async () => {
        mockRedisExists.mockResolvedValue(1);
        await restoreStockInRedis("prod_1", 2);
        expect(mockRedisIncrby).toHaveBeenCalledWith("inventory:stock:prod_1", 2);
    });
});

describe("Catalog Cache Invalidation & Audit Sanitization", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("invalidates catalog cache by bumping version key", async () => {
        mockRedisIncr.mockResolvedValue(2);
        await invalidateProductCache();
        expect(mockRedisIncr).toHaveBeenCalledWith("catalog:version");
    });

    it("strips sensitive fields from audit log details", async () => {
        mockPrisma.auditLog.create.mockResolvedValue({ id: "audit_1" });
        await recordAuditLog({
            actorId: "user_1",
            actorRole: "seller",
            action: "PRODUCT_UPDATED",
            resourceType: "Product",
            resourceId: "prod_1",
            details: {
                price: 99,
                password: "secret",
                apiKey: "sk_live_123",
                email: "user@example.com",
            },
        });
        expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
            data: {
                actorId: "user_1",
                actorRole: "seller",
                action: "PRODUCT_UPDATED",
                resourceType: "Product",
                resourceId: "prod_1",
                details: { price: 99 },
            },
        });
    });
});

describe("ImageKit Safe Cleanup", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.IMAGEKIT_URL_ENDPOINT = "https://ik.imagekit.io/demo";
    });

    it("skips images still referenced by other products and deletes unreferenced ones", async () => {
        const sharedUrl = "https://ik.imagekit.io/demo/tr:w-512/products/shared.jpg";
        const orphanUrl = "https://ik.imagekit.io/demo/tr:w-512/products/orphan.jpg";

        mockPrisma.product.count
            .mockResolvedValueOnce(1) // sharedUrl still referenced
            .mockResolvedValueOnce(0); // orphanUrl unused

        mockImageKitList.mockResolvedValue([
            { fileId: "file_orphan", filePath: "/products/orphan.jpg" },
        ]);
        mockImageKitDelete.mockResolvedValue({});

        const result = await cleanupUnusedImages([sharedUrl, orphanUrl], "prod_deleted");
        expect(result.skipped).toContain(sharedUrl);
        expect(result.deleted).toContain(orphanUrl);
        expect(mockImageKitDelete).toHaveBeenCalledTimes(1);
        expect(mockImageKitDelete).toHaveBeenCalledWith("file_orphan");
    });

    it("swallows ImageKit errors without throwing", async () => {
        const url = "https://ik.imagekit.io/demo/tr:w-512/products/fail.jpg";
        mockPrisma.product.count.mockResolvedValue(0);
        mockImageKitList.mockRejectedValue(new Error("ImageKit down"));

        const result = await cleanupUnusedImages([url], "prod_1");
        expect(result.skipped).toContain(url);
        expect(result.deleted).toHaveLength(0);
    });
});

describe("Product APIs: Pagination, CRUD Ownership & Stock Toggle", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockRedisGet.mockResolvedValue(null);
    });

    it("GET /api/products returns paginated results and metadata", async () => {
        mockPrisma.product.count.mockResolvedValue(25);
        mockPrisma.product.findMany.mockResolvedValue([
            { id: "p1", name: "Item 1", price: 20, rating: [], stockQuantity: 5, inStock: true },
        ]);

        const req = new Request(
            "http://localhost:3000/api/products?category=Electronics&minPrice=10&maxPrice=100&sort=price_asc&page=2&limit=10"
        );
        const res = await getProducts(req);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.pagination).toEqual({
            totalCount: 25,
            page: 2,
            limit: 10,
            totalPages: 3,
            hasNextPage: true,
            hasPrevPage: true,
        });
    });

    it("PATCH /api/store/product enforces seller ownership", async () => {
        mockAuth.mockResolvedValue({ userId: "seller_1" });
        mockAuthSeller.mockResolvedValue("store_1");
        mockPrisma.product.findFirst.mockResolvedValue(null);

        const req = new Request("http://localhost:3000/api/store/product", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ productId: "other_store_prod", price: 50 }),
        });
        const res = await patchStoreProduct(req);
        expect(res.status).toBe(404);
    });

    it("DELETE /api/store/product blocks deletion if order history exists", async () => {
        mockAuth.mockResolvedValue({ userId: "seller_1" });
        mockAuthSeller.mockResolvedValue("store_1");
        mockPrisma.product.findFirst.mockResolvedValue({
            id: "prod_1",
            storeId: "store_1",
            name: "Item",
            category: "Electronics",
            images: [],
        });
        mockPrisma.orderItem.count.mockResolvedValue(2);

        const req = new Request("http://localhost:3000/api/store/product?productId=prod_1", {
            method: "DELETE",
        });
        const res = await deleteStoreProduct(req);
        expect(res.status).toBe(409);
        expect(mockPrisma.product.delete).not.toHaveBeenCalled();
    });

    it("POST /api/store/stock-toggle toggles isPaused without mutating inStock when stockQuantity is 0", async () => {
        mockAuth.mockResolvedValue({ userId: "seller_1" });
        mockAuthSeller.mockResolvedValue("store_1");
        mockPrisma.product.findFirst.mockResolvedValue({
            id: "prod_1",
            storeId: "store_1",
            inStock: false,
            isPaused: true,
            stockQuantity: 0,
        });
        mockPrisma.product.update.mockResolvedValue({
            id: "prod_1",
            storeId: "store_1",
            inStock: false,
            isPaused: false,
            stockQuantity: 0,
        });

        const req = new Request("http://localhost:3000/api/store/stock-toggle", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ productId: "prod_1" }),
        });
        const res = await toggleStock(req);
        expect(res.status).toBe(200);
        expect(mockPrisma.product.update).toHaveBeenCalledWith({
            where: { id: "prod_1" },
            data: { isPaused: false },
        });
        const body = await res.json();
        expect(body.product.inStock).toBe(false);
        expect(body.product.isPaused).toBe(false);
    });
});
