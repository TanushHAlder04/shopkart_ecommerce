import { redis } from "@/lib/redis";

const CACHE_VERSION_KEY = "catalog:version";
const CATALOG_CACHE_TTL_SECONDS = 60;

async function getCacheVersion() {
    if (!redis) return "0";
    try {
        const version = await redis.get(CACHE_VERSION_KEY);
        return version ? String(version) : "0";
    } catch (error) {
        console.warn("Redis cache version read failed:", error?.message || error);
        return null;
    }
}

export async function buildCatalogCacheKey(params) {
    const version = await getCacheVersion();
    if (version === null) return null;

    const normalized = JSON.stringify({
        search: params.search || "",
        storeId: params.storeId || "",
        category: params.category || "",
        minPrice: params.minPrice ?? "",
        maxPrice: params.maxPrice ?? "",
        sort: params.sort || "newest",
        page: params.page || 1,
        limit: params.limit || 12,
    });

    return `catalog:v${version}:products:${normalized}`;
}

export async function getCachedCatalog(cacheKey) {
    if (!redis || !cacheKey) return null;
    try {
        const cached = await redis.get(cacheKey);
        if (!cached) return null;
        return typeof cached === "string" ? JSON.parse(cached) : cached;
    } catch (error) {
        console.warn("Redis catalog cache get failed:", error?.message || error);
        return null;
    }
}

export async function setCachedCatalog(cacheKey, payload, ttlSeconds = CATALOG_CACHE_TTL_SECONDS) {
    if (!redis || !cacheKey) return;
    try {
        await redis.set(cacheKey, JSON.stringify(payload), { ex: ttlSeconds });
    } catch (error) {
        console.warn("Redis catalog cache set failed:", error?.message || error);
    }
}

/**
 * Atomically bumps the catalog cache version so all stale product/category
 * list entries are bypassed immediately without slow KEYS scans.
 */
export async function invalidateProductCache() {
    if (!redis) return;
    try {
        await redis.incr(CACHE_VERSION_KEY);
    } catch (error) {
        console.warn("Redis catalog cache invalidation failed:", error?.message || error);
    }
}
