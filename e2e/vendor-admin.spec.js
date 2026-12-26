import { test, expect } from "@playwright/test";

test.describe("Vendor Order State Machine & Product Stock E2E", () => {
    test("seller orders page enforces valid next statuses and disables terminal orders", async ({ page }) => {
        await page.route("**/api/store/is-seller", async (route) => {
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                    isSeller: true,
                    storeInfo: {
                        id: "store_e2e_1",
                        name: "E2E Store",
                        username: "e2estore",
                        logo: "/assets/product_img1.png",
                        stripeAccountId: "acct_123",
                        stripeAccountStatus: "active",
                    },
                }),
            });
        });

        await page.route("**/api/store/orders*", async (route) => {
            if (route.request().method() === "GET") {
                await route.fulfill({
                    status: 200,
                    contentType: "application/json",
                    body: JSON.stringify({
                        success: true,
                        data: {
                            orders: [
                                {
                                    id: "ord_placed_1",
                                    total: 95,
                                    paymentMethod: "COD",
                                    isPaid: false,
                                    isCouponUsed: false,
                                    status: "ORDER_PLACED",
                                    createdAt: new Date().toISOString(),
                                    user: { name: "Alice", email: "alice@example.com" },
                                    address: { street: "1 Main", city: "Austin", state: "TX", zip: "78701", country: "US", phone: "555-1111" },
                                    orderItems: [],
                                },
                                {
                                    id: "ord_delivered_1",
                                    total: 50,
                                    paymentMethod: "STRIPE",
                                    isPaid: true,
                                    isCouponUsed: false,
                                    status: "DELIVERED",
                                    createdAt: new Date().toISOString(),
                                    user: { name: "Bob", email: "bob@example.com" },
                                    address: { street: "2 Main", city: "Austin", state: "TX", zip: "78701", country: "US", phone: "555-2222" },
                                    orderItems: [],
                                },
                            ],
                            pagination: {
                                totalCount: 2,
                                page: 1,
                                limit: 10,
                                totalPages: 1,
                                hasNextPage: false,
                                hasPrevPage: false,
                            },
                        },
                    }),
                });
            }
        });

        await page.goto("/store/orders");
        await expect(page.locator("text=Alice")).toBeVisible({ timeout: 10000 });
        await expect(page.locator("text=Bob")).toBeVisible();

        const selects = page.locator("select");
        await expect(selects.nth(0)).toBeEnabled();
        await expect(selects.nth(1)).toBeDisabled();
    });
});
