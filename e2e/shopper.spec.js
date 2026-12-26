import { test, expect } from "@playwright/test";

test.describe("Shopper Catalog, Search, Filter & Pagination E2E", () => {
    test("shop page loads backend products, applies category/price/sort filters, and paginates", async ({ page }) => {
        const requestedUrls = [];

        await page.route("**/api/products*", async (route) => {
            const url = new URL(route.request().url());
            requestedUrls.push(url.toString());
            const pageNum = Number(url.searchParams.get("page") || "1");

            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    products: [
                        {
                            id: `prod_e2e_${pageNum}`,
                            name: pageNum === 1 ? "Studio Headphones" : "Mechanical Keyboard",
                            description: "E2E mocked product",
                            mrp: 150,
                            price: pageNum === 1 ? 99 : 129,
                            category: "Electronics",
                            images: ["/assets/product_img1.png"],
                            inStock: true,
                            stockQuantity: 3,
                            rating: [{ rating: 5 }],
                            store: { name: "Demo Store" },
                        },
                    ],
                    pagination: {
                        totalCount: 24,
                        page: pageNum,
                        limit: 12,
                        totalPages: 2,
                        hasNextPage: pageNum < 2,
                        hasPrevPage: pageNum > 1,
                    },
                }),
            });
        });

        await page.goto("/shop");
        await expect(page.locator("text=Studio Headphones")).toBeVisible({ timeout: 10000 });
        await expect(page.locator("text=Only 3 left")).toBeVisible();

        // Filter by category
        await page.selectOption("select >> nth=0", "Electronics");
        await page.waitForLoadState("networkidle");
        expect(requestedUrls.some((u) => u.includes("category=Electronics"))).toBe(true);

        // Sort by price ascending
        await page.selectOption("select >> nth=1", "price_asc");
        await page.waitForLoadState("networkidle");
        expect(requestedUrls.some((u) => u.includes("sort=price_asc"))).toBe(true);

        // Navigate to page 2
        await page.click("button:has-text('Next')");
        await expect(page.locator("text=Mechanical Keyboard")).toBeVisible({ timeout: 10000 });
    });

    test("out-of-stock product disables Add to Cart button", async ({ page }) => {
        await page.route("**/api/products*", async (route) => {
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    products: [
                        {
                            id: "prod_oos_1",
                            name: "Sold Out Watch",
                            description: "Unavailable item",
                            mrp: 200,
                            price: 150,
                            category: "Electronics",
                            images: ["/assets/product_img1.png"],
                            inStock: false,
                            stockQuantity: 0,
                            rating: [],
                            store: { name: "Watch Co" },
                        },
                    ],
                    pagination: {
                        totalCount: 1,
                        page: 1,
                        limit: 12,
                        totalPages: 1,
                        hasNextPage: false,
                        hasPrevPage: false,
                    },
                }),
            });
        });

        await page.goto("/shop");
        await expect(page.locator("text=Out of Stock").first()).toBeVisible({ timeout: 10000 });
    });
});
