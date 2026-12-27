# ShopKart Testing Guide & Test Plans

This document provides both step-by-step manual test procedures for end-to-end multi-vendor e-commerce validation and an overview of automated test suites (Vitest unit/integration tests and Playwright end-to-end tests).

---

## 1. Manual Testing Checklist

Follow these exact numbered steps to verify critical business logic, security guards, and financial workflows in browser, Stripe Dashboard, and terminal environments.

### Flow A: Seller Application & Admin Approval
1. Open the application in the browser at `http://localhost:3000`.
2. Sign in as a test user via Clerk (e.g. `seller_test@shopkart.dev`).
3. Navigate to `/create-store` from the header menu or footer link.
4. Fill in the store registration form:
   - Store Name: `Acme Electronics`
   - Username: `acme-elec`
   - Description: `Quality audio and accessories.`
   - Email: `seller_test@shopkart.dev`
   - Contact: `+1 555-0199`
   - Address: `100 Innovation Way, Austin, TX 78701`
   - Logo: Upload any sample image (`.png` / `.webp`).
5. Submit the form. Verify toast message: `"applied, waiting for approval"`.
6. Open an incognito window, navigate to `http://localhost:3000`, and log in as the Admin user (Clerk user with `publicMetadata: { "role": "admin" }`).
7. Open `/admin/approve`. Confirm `Acme Electronics` appears in the pending list with full store info.
8. Click **Approve**. Verify the store status updates to `approved` and appears in `/admin/stores` with `Active` toggled ON.

### Flow B: Seller Stripe Connect Onboarding (`charges_enabled`)
1. As the approved seller user, navigate to `/store`.
2. Observe the seller dashboard displays the banner: `"Connect your Stripe Account to start receiving payouts"`.
3. Click **Connect Stripe**. Verify you are redirected to Stripe's hosted Express onboarding page (`connect.stripe.com`).
4. In Stripe Test Mode, complete onboarding using test credentials (use Stripe test phone `000-000-0000`, test SMS code `000-000`, and test routing/account numbers).
5. Upon redirect back to `/store` (via the `account.updated` webhook signed with `STRIPE_CONNECT_WEBHOOK_SECRET` or the throttled `GET /api/store/is-seller` API fallback), verify:
   - The store's `stripeAccountStatus` is `active` (requires `charges_enabled`, `payouts_enabled`, `details_submitted`, empty `currently_due`, and no `disabled_reason`).
   - The **Add Product** tab is now fully enabled.

### Flow C: Single-Store Checkout (Stripe Payment & Idempotent Webhook)
1. In the terminal, start the Stripe webhook listener forwarding to your local endpoint:
   ```bash
   stripe listen --forward-to localhost:3000/api/stripe
   ```
2. In the browser as a regular customer (`customer@shopkart.dev`), visit `/shop`.
3. Add 1 unit of `Acme Headphones` ($50.00) from `Acme Electronics` to your cart.
4. Go to `/cart` and proceed to checkout (`/cart` -> Order Summary).
5. Select a shipping address, select **Stripe Payment**, and click **Place Order**.
6. On the Stripe Checkout page, use test card `4242 4242 4242 4242`, any future MM/YY, and CVC `123`. Click **Pay**.
7. Observe redirection to `/loading?nextUrl=orders&orderId=...`.
8. Check the Stripe CLI terminal: observe `checkout.session.completed` received with HTTP 200.
9. Verify the `/loading` page resolves and redirects automatically to `/orders`, showing the order marked as **Paid**.
10. Check Stripe Dashboard (Connect Transfers): verify a single transfer of $45.00 ($50 - 10% platform fee) was dispatched to `Acme Electronics` with transfer group `ORDER_<id>`.
11. **Idempotency Resend Test**: In the terminal, resend the same webhook event:
    ```bash
    stripe events resend evt_<event_id_from_step_8>
    ```
12. Verify the server logs return `{ received: true, idempotent: true }` and **no second transfer** is created in Stripe Dashboard.

### Flow D: Multi-Store Checkout (Split Connect Transfers)
1. Add 1 item from Store A ($30.00) and 1 item from Store B ($40.00) to the cart.
2. Complete checkout via Stripe payment.
3. Observe the database creates two distinct `Order` records linked to Store A and Store B (`$5` shipping is charged once on the first store order for non-Plus users, `$0` on subsequent stores; Plus members pay `$0` shipping).
4. Verify Stripe Connect transfers:
   - Transfer 1: $27.00 sent to Store A's Stripe account.
   - Transfer 2: $36.00 sent to Store B's Stripe account.

### Flow E: Cash on Delivery (COD) Checkout
1. Add an in-stock product to cart.
2. At checkout, select **COD** as the payment method.
3. Click **Place Order**.
4. Verify immediate toast: `"Order placed successfully!"` and redirect to `/orders`.
5. Verify the order is created with `paymentMethod: "COD"`, `isPaid: false`, and the cart is emptied.

### Flow F: Coupon Validation & Rate Limiting (429 Fail-Closed)
1. In checkout, attempt to apply coupon code `NEW20`. Verify 20% discount is applied to the subtotal.
2. Rapidly click Apply 6 times within 10 seconds with arbitrary coupon codes.
3. Verify the 6th attempt returns HTTP 429: `"Too many attempts. Please wait a few seconds."`
4. Attempt to validate a coupon while logged out (unauthenticated HTTP POST to `/api/coupon`). Verify immediate HTTP 401 response.

---

## 2. Automated Test Matrix

| Category | File Path | Coverage | Runs Offline / In CI |
| :--- | :--- | :--- | :--- |
| **Checkout Calculation Unit** | `__tests__/checkout.test.js` | Shipping fees, Plus member waiver, coupon discount % | Yes |
| **Financial Split & Summary Unit** | `__tests__/financials.test.js` | Integer-cent split math, refunds, net sales, commission, vendor earnings, transfer states | Yes |
| **Checkout Stock & Rollback Unit** | `__tests__/checkoutStock.test.js` | Integer stock deduction, oversell block, Redis/Stripe rollback | Yes |
| **Catalog, Inventory & ImageKit Unit** | `__tests__/catalogInventory.test.js` | Validation, query caps, Lua/fallback/restore, cache bump, audit sanitization, ImageKit cleanup, CRUD ownership | Yes |
| **Order Lifecycle & Cart Unit** | `__tests__/orderLifecycle.test.js` | Server pricing, Zod schemas, state machine, role cancellation, cart stock check, order pagination | Yes |
| **Unit Business Logic** | `__tests__/unitBusinessLogic.test.js` | Zod schemas, taxRate/multi-vendor shipping, Stripe refunds, `apiHandleError`, `authSeller`, `cartSlice` | Yes |
| **P0/P1 Regression Tests** | `__tests__/pauseAndRating.regression.test.js` | `isPaused` vs `inStock` separation, replenish without auto-unpause, `/api/rating` auth/DELIVERED/ownership/duplicate | Yes |
| **API Auth & Security** | `__tests__/security.test.js` | `401` guards, Clerk `publicMetadata`, address whitelisting/`PATCH`/`DELETE`, `/api/orders` | Yes |
| **Rate Limiter Fail-Closed** | `__tests__/rateLimit.test.js` | Fail-closed `{ success: false }` on Redis outages | Yes |
| **Webhook Idempotency** | `__tests__/webhook.test.js` | Duplicate webhook event skipping & Connect transfer math | Yes |
| **RBAC & Ownership Integration** | `__tests__/authRbac.integration.test.js` | Shopper vs Admin, Vendor A vs B isolation, Customer A vs B cancel, non-seller `403` | Yes (mocked Prisma) |
| **Stripe Connect Sync** | `__tests__/stripeConnectSync.test.js` | Status mapping (`unlinked`/`pending`/`active`/`restricted`), Connect webhook signature & idempotency, throttled API fallback & failure resilience | Yes (mocked Stripe/Redis) |
| **Payments & Webhooks Integration** | `__tests__/paymentsWebhooks.integration.test.js` | Dual-secret signature verification, invalid signatures (`400`), `account.updated`, expiry stock restore, `payment_intent.succeeded` skip, coupon limits, multi-vendor checkout | Yes (mocked Prisma/Stripe) |
| **Real Concurrency & DB Integrity** | `__tests__/concurrency.integration.test.js` | 10 simultaneous checkouts (`stockQuantity = 1`) via Redis Lua + Postgres `FOR UPDATE`, `CHECK >= 0`, tx rollback | **Skipped by default** (requires `RUN_INTEGRATION_TESTS=true`, test Postgres, **and** reachable Redis via `redis.ping()`) |
| **Playwright E2E — Checkout/Vendor** | `e2e/checkout.spec.js` | Checkout UI flow, Stripe Connect onboarding banner, disabled publish when pending | Local / Staging (mocked APIs) |
| **Playwright E2E — Shopper** | `e2e/shopper.spec.js` | `/shop` catalog, category filter, sort (`expect.poll`), pagination, out-of-stock badge | Local / Staging (mocked APIs) |
| **Playwright E2E — Vendor Orders** | `e2e/vendor-admin.spec.js` | `/store/orders` valid next statuses & disabled terminal orders | Local / Staging (mocked APIs) |

---

## 3. Running Automated Tests

```bash
# Run unit tests (Vitest)
npm run test:unit

# Run integration tests (Vitest — mocked external boundaries)
npm run test:integration

# Run unit + integration together
npm run test:all

# Run real concurrency & DB integrity suite (NEVER point at production)
RUN_INTEGRATION_TESTS=true \
DATABASE_URL="postgresql://..." \
UPSTASH_REDIS_REST_URL="https://..." \
UPSTASH_REDIS_REST_TOKEN="..." \
npm run test:concurrency

# Run end-to-end tests (Playwright — build first)
npm run build
npm run test:e2e

# Interactive Playwright UI
npm run test:e2e:ui

# ESLint, Prisma validation & production build
npm run lint
npx prisma validate
npx prisma generate
npm run build
```

> **Note on skipped / external tests:**
> - `concurrency.integration.test.js` is intentionally skipped during normal `npm test` runs so it never touches a live or production database. It refuses to run if `NODE_ENV=production` unless `ALLOW_TEST_DB=true`.

---

## 4. GitHub Actions CI Workflow

Defined in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml), running on pushes to `main`/`master` and all pull requests:

1. Spins up an isolated `postgres:16-alpine` service container (`shopkart_ci`).
2. Installs dependencies with `npm ci` (Node.js 22 with npm cache).
3. Runs `npx prisma validate`, `npx prisma generate`, and `npx prisma migrate deploy` against the CI container.
4. Runs `npm run lint`, `npm run test:unit`, `npm run test:integration`, and `npm run build`.
5. Never connects to production databases or live Stripe accounts. Configure `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` as GitHub Actions secrets if required by your Clerk build-time validation.
