import { redis } from "@/lib/redis";

const STOCK_KEY_PREFIX = "inventory:stock:";
const STOCK_KEY_TTL_SECONDS = 60 * 60; // 1 hour cache TTL; PostgreSQL remains authoritative

/**
 * Atomic Lua script to reserve stock in Redis only if the key exists
 * and has sufficient quantity. Prevents concurrent overselling.
 *
 * Returns:
 *   >= 0 : remaining stock after reservation
 *   -1   : insufficient stock
 *   -2   : key missing (caller should sync from PostgreSQL)
 */
const RESERVE_STOCK_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then
  return -2
end
local currentNum = tonumber(current)
local qty = tonumber(ARGV[1])
if currentNum < qty then
  return -1
end
local remaining = redis.call('DECRBY', KEYS[1], qty)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
return remaining
`;

export function getStockKey(productId) {
    return `${STOCK_KEY_PREFIX}${productId}`;
}

export async function syncStockToRedis(productId, stockQuantity) {
    if (!redis || !productId) return;
    try {
        const safeQty = Math.max(0, Math.floor(Number(stockQuantity) || 0));
        await redis.set(getStockKey(productId), safeQty, { ex: STOCK_KEY_TTL_SECONDS });
    } catch (error) {
        console.warn(`Redis stock sync failed for ${productId}:`, error?.message || error);
    }
}

export async function deleteStockFromRedis(productId) {
    if (!redis || !productId) return;
    try {
        await redis.del(getStockKey(productId));
    } catch (error) {
        console.warn(`Redis stock delete failed for ${productId}:`, error?.message || error);
    }
}

/**
 * Attempts an atomic stock reservation in Redis using Lua.
 * Falls back gracefully to { reserved: false, fallback: true } if Redis is
 * unavailable or fails, so PostgreSQL (SELECT FOR UPDATE) remains authoritative.
 */
export async function reserveStockInRedis(productId, quantity, knownStock = null) {
    if (!redis) {
        return { reserved: false, fallback: true, reason: "redis_unavailable" };
    }

    const qty = Math.floor(Number(quantity));
    if (!Number.isInteger(qty) || qty <= 0) {
        return { reserved: false, fallback: false, reason: "invalid_quantity" };
    }

    const key = getStockKey(productId);
    try {
        let result = Number(
            await redis.eval(RESERVE_STOCK_LUA, [key], [qty, STOCK_KEY_TTL_SECONDS])
        );

        // Lazy-populate key from known PostgreSQL stock and retry once
        if (result === -2 && knownStock !== null && knownStock !== undefined) {
            await redis.set(key, Math.max(0, Math.floor(Number(knownStock))), {
                ex: STOCK_KEY_TTL_SECONDS,
                nx: true,
            });
            result = Number(
                await redis.eval(RESERVE_STOCK_LUA, [key], [qty, STOCK_KEY_TTL_SECONDS])
            );
        }

        if (result === -1) {
            return { reserved: false, fallback: false, reason: "insufficient_stock" };
        }
        if (result === -2) {
            return { reserved: false, fallback: true, reason: "key_missing" };
        }

        return { reserved: true, remaining: result };
    } catch (error) {
        console.warn(`Redis stock reserve failed for ${productId}:`, error?.message || error);
        return { reserved: false, fallback: true, reason: "redis_error" };
    }
}

/**
 * Restores previously reserved stock in Redis.
 * Only increments if the key exists to avoid inflating stale/missing entries.
 */
export async function restoreStockInRedis(productId, quantity) {
    if (!redis || !productId) return;
    const qty = Math.floor(Number(quantity));
    if (!Number.isInteger(qty) || qty <= 0) return;

    const key = getStockKey(productId);
    try {
        const exists = await redis.exists(key);
        if (exists) {
            await redis.incrby(key, qty);
            await redis.expire(key, STOCK_KEY_TTL_SECONDS);
        }
    } catch (error) {
        console.warn(`Redis stock restore failed for ${productId}:`, error?.message || error);
    }
}
