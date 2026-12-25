import { prisma } from "@/lib/prisma";

const SENSITIVE_KEY_PATTERN = /password|secret|token|apikey|api_key|card|cvv|email|phone|stripeaccountid/i;

function sanitizeDetails(details) {
    if (!details || typeof details !== "object" || Array.isArray(details)) {
        return {};
    }

    const cleaned = {};
    for (const [key, value] of Object.entries(details)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) continue;
        if (value && typeof value === "object" && !Array.isArray(value)) {
            cleaned[key] = sanitizeDetails(value);
        } else {
            cleaned[key] = value;
        }
    }
    return cleaned;
}

/**
 * Records an audit log entry without failing the primary operation if logging fails.
 */
export async function recordAuditLog(
    { actorId, actorRole, action, resourceType, resourceId, details = {} },
    tx = null
) {
    try {
        const db = tx || prisma;
        if (!db?.auditLog?.create) return null;

        return await db.auditLog.create({
            data: {
                actorId: String(actorId || "unknown"),
                actorRole: String(actorRole || "system"),
                action: String(action),
                resourceType: String(resourceType),
                resourceId: String(resourceId),
                details: sanitizeDetails(details),
            },
        });
    } catch (error) {
        console.warn("AuditLog write failed:", error?.message || error);
        return null;
    }
}
