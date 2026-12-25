import imagekit, { toFile } from "@/configs/imagekit";
import { recordAuditLog } from "@/lib/audit";
import { cleanupUnusedImages } from "@/lib/imagekit";
import { deleteStockFromRedis, syncStockToRedis } from "@/lib/inventory";
import { prisma } from "@/lib/prisma";
import { invalidateProductCache } from "@/lib/productCache";
import {
    isValidImageUrl,
    MAX_IMAGES_PER_PRODUCT,
    validateImageFiles,
    validateProductInput,
} from "@/lib/productValidation";
import authSeller from "@/middlewares/authSeller";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

async function uploadImagesToImageKit(imageFiles) {
    return Promise.all(
        imageFiles.map(async (image) => {
            const buffer = Buffer.from(await image.arrayBuffer());
            const file = await toFile(buffer, image.name);
            const response = await imagekit.files.upload({
                file,
                fileName: image.name,
                folder: "products",
            });

            return imagekit.helper.buildSrc({
                urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT,
                src: response.filePath,
                transformation: [
                    {
                        quality: 80,
                        format: "webp",
                        width: 512,
                    },
                ],
            });
        })
    );
}

async function refreshProductFts(productId) {
    try {
        await prisma.$executeRaw`
            UPDATE "Product"
            SET "fts" =
                setweight(to_tsvector('english', coalesce("name", '')), 'A') ||
                setweight(to_tsvector('english', coalesce("description", '')), 'B')
            WHERE "id" = ${productId}
        `;
    } catch (error) {
        console.warn(`FTS refresh skipped for ${productId}:`, error?.message || error);
    }
}

// Add new product
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return NextResponse.json({ error: "not authorized" }, { status: 401 });
        }

        const formData = await request.formData();
        const rawInput = {
            name: formData.get("name"),
            description: formData.get("description"),
            mrp: formData.get("mrp"),
            price: formData.get("price"),
            category: formData.get("category"),
            stockQuantity: formData.get("stockQuantity") ?? 10,
        };

        const validation = validateProductInput(rawInput, { partial: false });
        if (!validation.valid) {
            return NextResponse.json({ error: validation.error }, { status: 400 });
        }

        const images = formData.getAll("images").filter((f) => f && f.size > 0);
        if (images.length < 1) {
            return NextResponse.json({ error: "At least one product image is required" }, { status: 400 });
        }

        const fileCheck = validateImageFiles(images);
        if (!fileCheck.valid) {
            return NextResponse.json({ error: fileCheck.error }, { status: 400 });
        }

        const imageUrls = await uploadImagesToImageKit(images);
        const stockQuantity = validation.data.stockQuantity;

        const product = await prisma.product.create({
            data: {
                name: validation.data.name,
                description: validation.data.description,
                mrp: validation.data.mrp,
                price: validation.data.price,
                category: validation.data.category,
                stockQuantity,
                inStock: stockQuantity > 0,
                images: imageUrls,
                storeId,
            },
        });

        await refreshProductFts(product.id);
        await syncStockToRedis(product.id, stockQuantity);
        await invalidateProductCache();
        await recordAuditLog({
            actorId: userId,
            actorRole: "seller",
            action: "PRODUCT_CREATED",
            resourceType: "Product",
            resourceId: product.id,
            details: {
                storeId,
                category: product.category,
                price: product.price,
                mrp: product.mrp,
                stockQuantity: product.stockQuantity,
            },
        });

        return NextResponse.json({ product, message: "Product added successfully" });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}

// Get all products for a seller
export async function GET() {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return NextResponse.json({ error: "not authorized" }, { status: 401 });
        }

        const products = await prisma.product.findMany({
            where: { storeId },
            orderBy: { createdAt: "desc" },
        });

        return NextResponse.json({ products });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}

// Update an existing product owned by the seller
export async function PATCH(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return NextResponse.json({ error: "not authorized" }, { status: 401 });
        }

        const contentType = request.headers.get("content-type") || "";
        let productId = null;
        let rawInput = {};
        let newImageFiles = [];
        let retainedImages = null;

        if (contentType.includes("multipart/form-data")) {
            const formData = await request.formData();
            productId = formData.get("productId") || formData.get("id");
            for (const key of ["name", "description", "mrp", "price", "category", "stockQuantity", "inStock"]) {
                const value = formData.get(key);
                if (value !== null) rawInput[key] = value;
            }
            const existingRaw = formData.get("existingImages");
            if (existingRaw !== null) {
                try {
                    const parsedUrls = JSON.parse(existingRaw);
                    if (!Array.isArray(parsedUrls)) {
                        return NextResponse.json({ error: "Invalid existingImages format" }, { status: 400 });
                    }
                    retainedImages = parsedUrls;
                } catch {
                    return NextResponse.json({ error: "Invalid existingImages JSON" }, { status: 400 });
                }
            }
            newImageFiles = formData.getAll("images").filter((f) => f && f.size > 0);
        } else {
            const body = await request.json();
            productId = body.productId || body.id;
            rawInput = body;
            if (Array.isArray(body.images)) {
                retainedImages = body.images;
            }
        }

        if (!productId || typeof productId !== "string") {
            return NextResponse.json({ error: "productId is required" }, { status: 400 });
        }

        const existingProduct = await prisma.product.findFirst({
            where: { id: productId, storeId },
        });
        if (!existingProduct) {
            return NextResponse.json({ error: "Product not found" }, { status: 404 });
        }

        const validation = validateProductInput(rawInput, { partial: true });
        if (!validation.valid) {
            return NextResponse.json({ error: validation.error }, { status: 400 });
        }

        const updateData = { ...validation.data };

        // Validate MRP >= Price against merged existing values
        const effectivePrice = updateData.price ?? existingProduct.price;
        const effectiveMrp = updateData.mrp ?? existingProduct.mrp;
        if (effectiveMrp < effectivePrice) {
            return NextResponse.json(
                { error: "MRP must be greater than or equal to price" },
                { status: 400 }
            );
        }

        // Sync inStock with stockQuantity when stockQuantity changes
        if (updateData.stockQuantity !== undefined) {
            if (updateData.stockQuantity === 0) {
                updateData.inStock = false;
            } else if (updateData.inStock === undefined && existingProduct.stockQuantity === 0) {
                updateData.inStock = true;
            }
        } else if (updateData.inStock === true && existingProduct.stockQuantity <= 0) {
            return NextResponse.json(
                { error: "Cannot mark product in stock when stock quantity is 0" },
                { status: 400 }
            );
        }

        // Handle images (retain + upload new)
        let removedImageUrls = [];
        if (retainedImages !== null || newImageFiles.length > 0) {
            const kept = retainedImages !== null ? retainedImages : existingProduct.images;
            for (const url of kept) {
                if (!isValidImageUrl(url)) {
                    return NextResponse.json({ error: "Invalid image URL provided" }, { status: 400 });
                }
            }

            if (newImageFiles.length > 0) {
                const fileCheck = validateImageFiles(newImageFiles);
                if (!fileCheck.valid) {
                    return NextResponse.json({ error: fileCheck.error }, { status: 400 });
                }
            }

            if (kept.length + newImageFiles.length < 1) {
                return NextResponse.json(
                    { error: "At least one product image is required" },
                    { status: 400 }
                );
            }
            if (kept.length + newImageFiles.length > MAX_IMAGES_PER_PRODUCT) {
                return NextResponse.json(
                    { error: `Maximum ${MAX_IMAGES_PER_PRODUCT} images allowed per product` },
                    { status: 400 }
                );
            }

            const uploadedUrls =
                newImageFiles.length > 0 ? await uploadImagesToImageKit(newImageFiles) : [];
            const nextImages = [...kept, ...uploadedUrls];
            removedImageUrls = existingProduct.images.filter((url) => !nextImages.includes(url));
            updateData.images = nextImages;
        }

        if (Object.keys(updateData).length === 0) {
            return NextResponse.json({ error: "No valid fields to update" }, { status: 400 });
        }

        const updatedProduct = await prisma.product.update({
            where: { id: productId },
            data: updateData,
        });

        if (updateData.name !== undefined || updateData.description !== undefined) {
            await refreshProductFts(productId);
        }

        if (updateData.stockQuantity !== undefined) {
            await syncStockToRedis(productId, updatedProduct.stockQuantity);
        }

        await invalidateProductCache();

        if (removedImageUrls.length > 0) {
            await cleanupUnusedImages(removedImageUrls, productId);
        }

        await recordAuditLog({
            actorId: userId,
            actorRole: "seller",
            action: "PRODUCT_UPDATED",
            resourceType: "Product",
            resourceId: productId,
            details: {
                storeId,
                changedFields: Object.keys(updateData),
                previousStock: existingProduct.stockQuantity,
                newStock: updatedProduct.stockQuantity,
                previousPrice: existingProduct.price,
                newPrice: updatedProduct.price,
            },
        });

        return NextResponse.json({
            product: updatedProduct,
            message: "Product updated successfully",
        });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}

// Delete a product owned by the seller (blocks deletion if referenced by order history)
export async function DELETE(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return NextResponse.json({ error: "not authorized" }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        let productId = searchParams.get("productId") || searchParams.get("id");
        if (!productId) {
            const body = await request.json().catch(() => ({}));
            productId = body?.productId || body?.id;
        }

        if (!productId) {
            return NextResponse.json({ error: "productId is required" }, { status: 400 });
        }

        const product = await prisma.product.findFirst({
            where: { id: productId, storeId },
        });
        if (!product) {
            return NextResponse.json({ error: "Product not found" }, { status: 404 });
        }

        const orderItemCount = await prisma.orderItem.count({
            where: { productId },
        });

        if (orderItemCount > 0) {
            return NextResponse.json(
                {
                    error: "Cannot delete a product with existing order history. Set stock to 0 or toggle it out of stock instead.",
                },
                { status: 409 }
            );
        }

        await prisma.product.delete({
            where: { id: productId },
        });

        await deleteStockFromRedis(productId);
        await invalidateProductCache();
        await cleanupUnusedImages(product.images, productId);

        await recordAuditLog({
            actorId: userId,
            actorRole: "seller",
            action: "PRODUCT_DELETED",
            resourceType: "Product",
            resourceId: productId,
            details: {
                storeId,
                name: product.name,
                category: product.category,
            },
        });

        return NextResponse.json({ id: productId, message: "Product deleted successfully" });
    } catch (error) {
        console.error(error);
        if (error.code === "P2003") {
            return NextResponse.json(
                { error: "Cannot delete a product referenced by existing orders." },
                { status: 409 }
            );
        }
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
