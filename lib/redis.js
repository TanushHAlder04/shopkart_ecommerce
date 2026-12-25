import { Redis } from "@upstash/redis";

let redisInstance = null;

try {
    if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
        redisInstance = new Redis({
            url: process.env.UPSTASH_REDIS_REST_URL,
            token: process.env.UPSTASH_REDIS_REST_TOKEN,
        });
    }
} catch (error) {
    console.warn("Upstash Redis initialization warning:", error);
}

export const redis = redisInstance;
export default redisInstance;
