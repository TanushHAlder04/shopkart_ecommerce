import imagekit from "@/configs/imagekit";
import { prisma } from "@/lib/prisma";

/**
 * Extracts the ImageKit file path (relative to urlEndpoint) from a transformed URL.
 */
export function extractImageKitPath(url) {
    if (typeof url !== "string" || !url.trim()) return null;
    try {
        const endpoint = process.env.IMAGEKIT_URL_ENDPOINT;
        if (!endpoint) return null;

        const endpointUrl = new URL(endpoint);
        const imageUrl = new URL(url);
        if (imageUrl.hostname !== endpointUrl.hostname) return null;

        const basePath = endpointUrl.pathname.replace(/\/$/, "");
        let relPath = imageUrl.pathname;
        if (basePath && relPath.startsWith(basePath)) {
            relPath = relPath.slice(basePath.length);
        }

        // Remove ImageKit transformation segment like /tr:w-512,q-80,f-webp/
        relPath = relPath.replace(/^\/tr:[^/]+\//, "/");
        return relPath || null;
    } catch {
        return null;
    }
}

/**
 * Safely deletes old ImageKit images that are no longer referenced by any other product.
 * Never throws so product mutations are never corrupted by cleanup failures.
 */
export async function cleanupUnusedImages(removedUrls, excludeProductId = null) {
    if (!Array.isArray(removedUrls) || removedUrls.length === 0) return { deleted: [], skipped: [] };

    const deleted = [];
    const skipped = [];

    for (const url of removedUrls) {
        try {
            // Ensure no other product still references this exact image URL
            const refs = await prisma.product.count({
                where: {
                    images: { has: url },
                    ...(excludeProductId ? { id: { not: excludeProductId } } : {}),
                },
            });

            if (refs > 0) {
                skipped.push(url);
                continue;
            }

            const filePath = extractImageKitPath(url);
            if (!filePath || !imagekit?.files?.list || !imagekit?.files?.delete) {
                skipped.push(url);
                continue;
            }

            const fileName = filePath.split("/").pop();
            const matches = await imagekit.files.list({
                searchQuery: `name = "${fileName}"`,
                limit: 10,
            });

            const fileRecord = Array.isArray(matches)
                ? matches.find((f) => f.filePath === filePath)
                : null;

            if (fileRecord?.fileId) {
                await imagekit.files.delete(fileRecord.fileId);
                deleted.push(url);
            } else {
                skipped.push(url);
            }
        } catch (error) {
            console.warn(`ImageKit cleanup failed for ${url}:`, error?.message || error);
            skipped.push(url);
        }
    }

    return { deleted, skipped };
}
