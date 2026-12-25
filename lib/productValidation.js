import { isValidCategory, PRODUCT_CATEGORIES } from "@/lib/categories";

export const ALLOWED_IMAGE_MIME_TYPES = [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/avif",
];

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB
export const MAX_IMAGES_PER_PRODUCT = 4;
export const MAX_PAGE_SIZE = 50;
export const DEFAULT_PAGE_SIZE = 12;

export const ALLOWED_SORT_OPTIONS = ["newest", "price_asc", "price_desc", "rating"];

export function isValidImageUrl(url) {
    if (typeof url !== "string" || !url.trim()) return false;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return false;
        }
        const endpoint = process.env.IMAGEKIT_URL_ENDPOINT;
        if (endpoint) {
            const endpointHost = new URL(endpoint).hostname;
            if (parsed.hostname === endpointHost) return true;
        }
        // Allow standard HTTPS image URLs (e.g. seeded/external ImageKit URLs)
        return parsed.protocol === "https:";
    } catch {
        return false;
    }
}

export function validateImageFiles(files) {
    if (!Array.isArray(files)) return { valid: false, error: "Invalid image upload payload" };
    if (files.length > MAX_IMAGES_PER_PRODUCT) {
        return { valid: false, error: `Maximum ${MAX_IMAGES_PER_PRODUCT} images allowed per product` };
    }

    for (const file of files) {
        if (!file || typeof file.arrayBuffer !== "function") {
            return { valid: false, error: "Invalid image file" };
        }
        if (file.type && !ALLOWED_IMAGE_MIME_TYPES.includes(file.type.toLowerCase())) {
            return {
                valid: false,
                error: `Unsupported image format: ${file.type}. Allowed: JPEG, PNG, WebP, GIF, AVIF`,
            };
        }
        if (typeof file.size === "number" && file.size > MAX_IMAGE_SIZE_BYTES) {
            return { valid: false, error: "Each image must be 5MB or smaller" };
        }
    }

    return { valid: true };
}

/**
 * Validates product creation or partial update fields.
 * Never trusts client-provided storeId or ownership fields.
 */
export function validateProductInput(raw, { partial = false } = {}) {
    const errors = [];
    const data = {};

    const has = (key) => raw[key] !== undefined && raw[key] !== null && raw[key] !== "";

    if (!partial || has("name")) {
        const name = typeof raw.name === "string" ? raw.name.trim() : "";
        if (!name || name.length < 2 || name.length > 160) {
            errors.push("Product name must be between 2 and 160 characters");
        } else {
            data.name = name;
        }
    }

    if (!partial || has("description")) {
        const description = typeof raw.description === "string" ? raw.description.trim() : "";
        if (!description || description.length < 5 || description.length > 5000) {
            errors.push("Product description must be between 5 and 5000 characters");
        } else {
            data.description = description;
        }
    }

    if (!partial || has("price")) {
        const price = Number(raw.price);
        if (!Number.isFinite(price) || price <= 0) {
            errors.push("Price must be a positive number");
        } else {
            data.price = parseFloat(price.toFixed(2));
        }
    }

    if (!partial || has("mrp")) {
        const mrp = Number(raw.mrp);
        if (!Number.isFinite(mrp) || mrp <= 0) {
            errors.push("MRP must be a positive number");
        } else {
            data.mrp = parseFloat(mrp.toFixed(2));
        }
    }

    if (data.price !== undefined && data.mrp !== undefined && data.mrp < data.price) {
        errors.push("MRP must be greater than or equal to price");
    }

    if (!partial || has("category")) {
        const category = typeof raw.category === "string" ? raw.category.trim() : "";
        if (!isValidCategory(category)) {
            errors.push(`Invalid category. Allowed: ${PRODUCT_CATEGORIES.join(", ")}`);
        } else {
            data.category = category;
        }
    }

    if (!partial || has("stockQuantity")) {
        const rawStock = raw.stockQuantity ?? (partial ? undefined : 1);
        const stockQuantity = Number(rawStock);
        if (!Number.isInteger(stockQuantity) || stockQuantity < 0) {
            errors.push("Stock quantity must be a non-negative integer");
        } else {
            data.stockQuantity = stockQuantity;
        }
    }

    if (has("inStock")) {
        const inStock = raw.inStock === true || raw.inStock === "true";
        data.inStock = inStock;
    }

    if (errors.length > 0) {
        return { valid: false, error: errors[0], errors };
    }

    return { valid: true, data };
}

/**
 * Validates and normalizes GET /api/products query parameters.
 */
export function parseProductQueryParams(searchParams) {
    const errors = [];

    const search = (searchParams.get("search") || "").trim();
    const storeId = (searchParams.get("storeId") || "").trim() || null;
    const rawCategory = (searchParams.get("category") || "").trim();
    const category = rawCategory && rawCategory.toLowerCase() !== "all" ? rawCategory : null;

    if (category && !isValidCategory(category)) {
        errors.push(`Invalid category filter. Allowed: ${PRODUCT_CATEGORIES.join(", ")}`);
    }

    const rawMinPrice = searchParams.get("minPrice");
    let minPrice = null;
    if (rawMinPrice !== null && rawMinPrice.trim() !== "") {
        const parsed = Number(rawMinPrice);
        if (!Number.isFinite(parsed) || parsed < 0) {
            errors.push("minPrice must be a non-negative number");
        } else {
            minPrice = parsed;
        }
    }

    const rawMaxPrice = searchParams.get("maxPrice");
    let maxPrice = null;
    if (rawMaxPrice !== null && rawMaxPrice.trim() !== "") {
        const parsed = Number(rawMaxPrice);
        if (!Number.isFinite(parsed) || parsed < 0) {
            errors.push("maxPrice must be a non-negative number");
        } else {
            maxPrice = parsed;
        }
    }

    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
        errors.push("minPrice cannot be greater than maxPrice");
    }

    const rawSort = (searchParams.get("sort") || "newest").trim().toLowerCase();
    const sort = ALLOWED_SORT_OPTIONS.includes(rawSort) ? rawSort : null;
    if (!sort) {
        errors.push(`Invalid sort option. Allowed: ${ALLOWED_SORT_OPTIONS.join(", ")}`);
    }

    const rawPage = searchParams.get("page");
    let page = 1;
    if (rawPage !== null && rawPage.trim() !== "") {
        const parsed = Number(rawPage);
        if (!Number.isInteger(parsed) || parsed < 1) {
            errors.push("page must be a positive integer");
        } else {
            page = parsed;
        }
    }

    const rawLimit = searchParams.get("limit");
    let limit = DEFAULT_PAGE_SIZE;
    if (rawLimit !== null && rawLimit.trim() !== "") {
        const parsed = Number(rawLimit);
        if (!Number.isInteger(parsed) || parsed < 1) {
            errors.push("limit must be a positive integer");
        } else {
            limit = Math.min(parsed, MAX_PAGE_SIZE);
        }
    }

    if (errors.length > 0) {
        return { valid: false, error: errors[0], errors };
    }

    return {
        valid: true,
        params: {
            search,
            storeId,
            category,
            minPrice,
            maxPrice,
            sort,
            page,
            limit,
            skip: (page - 1) * limit,
        },
    };
}
