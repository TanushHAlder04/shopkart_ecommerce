import { Prisma } from "@/lib/generated/prisma";
import { PRODUCT_CATEGORIES } from "@/lib/categories";
import { prisma } from "@/lib/prisma";
import {
    buildCatalogCacheKey,
    getCachedCatalog,
    setCachedCatalog,
} from "@/lib/productCache";
import { parseProductQueryParams } from "@/lib/productValidation";
import { NextResponse } from "next/server";

const PRODUCT_INCLUDE = {
    rating: {
        select: {
            createdAt: true,
            rating: true,
            review: true,
            user: { select: { name: true, image: true } },
        },
    },
    store: {
        select: {
            id: true,
            name: true,
            username: true,
            logo: true,
            isActive: true,
        },
    },
};

function buildSortOrder(sort) {
    switch (sort) {
        case "price_asc":
            return { price: "asc" };
        case "price_desc":
            return { price: "desc" };
        case "newest":
        default:
            return { createdAt: "desc" };
    }
}

export async function GET(request) {
    try {
        const { searchParams } = new URL(request.url);
        const parsed = parseProductQueryParams(searchParams);

        if (!parsed.valid) {
            return NextResponse.json({ error: parsed.error }, { status: 400 });
        }

        const { search, storeId, category, minPrice, maxPrice, sort, page, limit, skip } =
            parsed.params;

        const cacheKey = await buildCatalogCacheKey(parsed.params);
        const cachedPayload = await getCachedCatalog(cacheKey);
        if (cachedPayload) {
            return NextResponse.json(cachedPayload);
        }

        let products = [];
        let totalCount = 0;

        if (search || sort === "rating") {
            const conditions = [
                Prisma.sql`p."inStock" = true`,
                Prisma.sql`p."isPaused" = false`,
                Prisma.sql`p."stockQuantity" > 0`,
                Prisma.sql`s."isActive" = true`,
            ];

            if (storeId) {
                conditions.push(Prisma.sql`p."storeId" = ${storeId}`);
            }
            if (category) {
                conditions.push(Prisma.sql`p."category" = ${category}`);
            }
            if (minPrice !== null) {
                conditions.push(Prisma.sql`p."price" >= ${minPrice}`);
            }
            if (maxPrice !== null) {
                conditions.push(Prisma.sql`p."price" <= ${maxPrice}`);
            }
            if (search) {
                conditions.push(
                    Prisma.sql`p."fts" @@ websearch_to_tsquery('english', ${search})`
                );
            }

            const whereClause = Prisma.join(conditions, " AND ");

            let orderClause;
            if (search && sort === "newest") {
                orderClause = Prisma.sql`ts_rank(p."fts", websearch_to_tsquery('english', ${search})) DESC, p."createdAt" DESC`;
            } else if (sort === "price_asc") {
                orderClause = Prisma.sql`p."price" ASC, p."createdAt" DESC`;
            } else if (sort === "price_desc") {
                orderClause = Prisma.sql`p."price" DESC, p."createdAt" DESC`;
            } else if (sort === "rating") {
                orderClause = Prisma.sql`COALESCE(AVG(r."rating"), 0) DESC, p."createdAt" DESC`;
            } else {
                orderClause = Prisma.sql`p."createdAt" DESC`;
            }

            const countRows = await prisma.$queryRaw`
                SELECT COUNT(DISTINCT p."id")::int AS total
                FROM "Product" p
                JOIN "Store" s ON p."storeId" = s."id"
                WHERE ${whereClause}
            `;
            totalCount = Number(countRows?.[0]?.total || 0);

            if (totalCount > 0) {
                const rankedRows = await prisma.$queryRaw`
                    SELECT p."id"
                    FROM "Product" p
                    JOIN "Store" s ON p."storeId" = s."id"
                    LEFT JOIN "Rating" r ON r."productId" = p."id"
                    WHERE ${whereClause}
                    GROUP BY p."id", s."id"
                    ORDER BY ${orderClause}
                    LIMIT ${limit}
                    OFFSET ${skip}
                `;

                const ids = rankedRows.map((row) => row.id);
                if (ids.length > 0) {
                    const hydrated = await prisma.product.findMany({
                        where: { id: { in: ids } },
                        include: PRODUCT_INCLUDE,
                    });
                    const byId = new Map(hydrated.map((p) => [p.id, p]));
                    products = ids.map((id) => byId.get(id)).filter(Boolean);
                }
            }
        } else {
            const where = {
                inStock: true,
                isPaused: false,
                stockQuantity: { gt: 0 },
                store: { isActive: true },
                ...(storeId ? { storeId } : {}),
                ...(category ? { category } : {}),
                ...(minPrice !== null || maxPrice !== null
                    ? {
                          price: {
                              ...(minPrice !== null ? { gte: minPrice } : {}),
                              ...(maxPrice !== null ? { lte: maxPrice } : {}),
                          },
                      }
                    : {}),
            };

            const [count, rows] = await Promise.all([
                prisma.product.count({ where }),
                prisma.product.findMany({
                    where,
                    include: PRODUCT_INCLUDE,
                    orderBy: buildSortOrder(sort),
                    skip,
                    take: limit,
                }),
            ]);

            totalCount = count;
            products = rows;
        }

        const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / limit);

        const payload = {
            products,
            categories: PRODUCT_CATEGORIES,
            pagination: {
                totalCount,
                page,
                limit,
                totalPages,
                hasNextPage: page < totalPages,
                hasPrevPage: page > 1,
            },
        };

        await setCachedCatalog(cacheKey, payload);

        return NextResponse.json(payload);
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
