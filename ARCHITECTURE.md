# ShopKart System Architecture & Engineering Guide

## 1. Checkout & Financial Request Lifecycle

The checkout lifecycle is engineered for atomic consistency, zero double-payouts, and strict isolation between database transactions and external network requests.

```
+-----------------------------------------------------------------------------------+
| 1. Client Trigger (components/OrderSummary.jsx)                                   |
|    - User selects address, payment method (COD / STRIPE), applies optional coupon |
|    - Submits FormData to placeOrderAction (app/actions/checkout.js)               |
+----------------------------------------+------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| 2. Stock Verification & Row-Level Locking (app/actions/checkout.js)               |
|    - Authenticates user via `await auth()` from `@clerk/nextjs/server`            |
|    - Starts atomic `prisma.$transaction(...)`:                                    |
|      * Acquires pessimistic row lock: `SELECT ... FOR UPDATE` on each product     |
|      * Validates `!isPaused && inStock && stockQuantity >= quantity`              |
|      * Decrements `stockQuantity` (DB trigger syncs `inStock = stockQuantity > 0`)|
|      * Groups items by `storeId` for multi-vendor distribution                    |
|      * Calculates per-store subtotals, coupon deductions, shipping, tax (0 dflt)  |
|      * Creates `Order` and `OrderItem` records (isPaid: false)                    |
|    - Commits transaction immediately BEFORE initiating any network calls          |
+----------------------------------------+------------------------------------------+
                                         |
            +----------------------------+----------------------------+
            | (PaymentMethod === 'COD')                               | (PaymentMethod === 'STRIPE')
            v                                                         v
+------------------------------------------+ +--------------------------------------+
| 3a. Cash On Delivery Flow                | | 3b. Stripe Session Creation          |
|    - Clears user's DB cart               | |    - Calls stripe.checkout.sessions  |
|    - Returns { success: true }           | |      .create with 30-min expiry      |
|    - Frontend redirects to /orders       | |    - On error: rolls back DB stock   |
|                                          | |    - Returns { url: session.url }    |
+------------------------------------------+ +------------------+-------------------+
                                                                |
                                                                v
+-----------------------------------------------------------------------------------+
| 4. Client Payment & Polling (app/(public)/loading/page.jsx)                       |
|    - User completes payment on Stripe Checkout page                               |
|    - Redirected to `/loading?nextUrl=orders&orderId=<ids>`                        |
|    - Polling interval queries `/api/orders/verify-payment?orderId=<ids>`          |
|    - Navigates to `/orders` once `isPaid === true` is confirmed by webhook        |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| 5. Webhook Ingestion & Idempotency (app/api/stripe/route.js)                      |
|    - Verifies raw body with `constructDualStripeEvent` (`lib/stripeConnect.js`):  |
|      tries `STRIPE_WEBHOOK_SECRET` first, then `STRIPE_CONNECT_WEBHOOK_SECRET`    |
|    - Calculates `platformFee` (10%) & `vendorAmount` (90%) via `lib/financials.js` |
|    - Syncs `charge.refunded`, `transfer.created`, and `transfer.failed` events     |
|    - Filters on `checkout.session.completed` (ignores payment_intent.succeeded)   |
|    - Handles `account.updated` via `mapStripeAccountStatus` (`active` requires    |
|      `charges_enabled && payouts_enabled && details_submitted`, no `currently_due`|
|      and no `disabled_reason`; otherwise `pending` or `restricted`)               |
|    - Throttled API fallback (`syncConnectedAccountFromStripe`, 60s Redis TTL) in  |
|      `GET /api/store/is-seller` refreshes `pending` accounts on Stripe delays     |
|    - Atomic Transaction:                                                          |
|      * Inserts `stripeEvent.create` and updates orders `isPaid: true` atomically  |
|      * Clears user's cart `{ cart: {} }` in database                              |
|      * Collects vendor payout metadata into a pending list                        |
|    - Commits DB transaction                                                       |
+----------------------------------------+------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| 6. Vendor Connect Transfers (app/api/stripe/route.js)                             |
|    - Dispatches Stripe Connect transfers strictly OUTSIDE the database transaction|
|    - Passes `source_transaction` (`latest_charge`) & `transfer_group` so transfers|
|      succeed even with $0 available balance; persists `transferId`/`transferStatus`|
|    - Cancellation/refunds call `stripe.transfers.createReversal` idempotently     |
|    - Transferred to seller's `stripeAccountId` with deterministic idempotency:    |
|      `idempotencyKey: 'transfer_${transfer.orderId}'`                             |
+-----------------------------------------------------------------------------------+
```

---

## 2. Core Infrastructure & Technology Choices

### Clerk (`@clerk/nextjs`)
- **Role**: Handles end-to-end authentication, session tokens, user metadata (e.g. `plan: 'plus'`), and multi-factor security.
- **Why Chosen**: Next.js 15 App Router native compatibility with server-side `await auth()` helper. Eliminates the operational overhead and security risk of managing password hashing, session cookies, and OAuth refresh rotations in-house while providing granular RBAC via public metadata.

### Prisma ORM + Neon Postgres (`@prisma/client`, `@prisma/adapter-neon`)
- **Role**: Type-safe relational data modeling, query generation, and serverless connection management.
- **Why Chosen**: Neon provides serverless Postgres with pooling over WebSockets. Prisma combined with the Neon adapter and a `globalThis.prisma` client singleton eliminates connection pool starvation during development hot-reloads and serverless function cold-starts. Pessimistic row locking (`SELECT FOR UPDATE`) via raw transactions guarantees zero inventory overselling in high-concurrency spikes over optimistic concurrency control (which requires retry loops and degrades under contention).

### Inngest (`inngest`)
- **Role**: Durable, serverless event-driven background job orchestration.
- **Why Chosen**: Inngest handles durable step execution and sleep primitives (`step.sleepUntil`) directly without requiring persistent worker containers (like Celery/BullMQ) or Redis-backed task runners. Coupon expiration events (`app/coupon.expired`) sleep until the exact `expiresAt` timestamp and perform idempotent batch cleanup (`deleteMany`) with automated retries on network transient failures.

### Upstash Redis & Rate Limiting (`@upstash/ratelimit`, `@upstash/redis`)
- **Role**: Edge-compatible sliding-window rate limiting for security-sensitive API routes (store registration, coupon brute-forcing, review submission).
- **Why Chosen**: Upstash offers HTTP-based Redis tailored for serverless edge runtimes without persistent TCP connection overhead. The sliding window algorithm was chosen over token bucket / fixed window because it strictly prevents burst-boundary doubling at the edge of time windows while maintaining predictable rate decay. Rate limiters fail closed (`{ success: false }`) on Redis outages to protect financial assets.

### Stripe Connect (Express Accounts)
- **Role**: Multi-vendor marketplace onboarding and automated split payouts.
- **Why Chosen**: Multi-vendor commerce requires separate KYC verification, tax reporting, and payout schedules for independent sellers. Stripe Connect Express handles seller onboarding hosted flows, bank account verification, and direct transfers (`stripe.transfers.create`) while allowing the platform to deduct a 10% marketplace fee automatically.

### PostgreSQL Full-Text Search (tsvector + GIN Index)
- **Role**: Sub-millisecond text search and relevance ranking over product catalogs.
- **Why Chosen**: Postgres native `tsvector` (`p.fts`) automatically maintained by the `product_fts_update` trigger (`BEFORE INSERT OR UPDATE OF name, description`) and indexed with a Generalized Inverted Index (`product_fts_idx GIN(fts)`) provides sub-millisecond full-text search with `ts_rank` relevance ordering directly in the database. This avoids the cost, infrastructure maintenance, and data synchronization overhead of external search engines (such as Elasticsearch or Algolia) for catalog sizes under 100k items.

---

## 3. High-Level System Architecture

```mermaid
flowchart LR
    User["Browser (Shopper / Vendor / Admin)"]
    MW["middleware.ts (Clerk Auth)"]
    App["Next.js 15 App Router (SSR Layouts + API Routes + Server Actions)"]
    Redis["Upstash Redis (Lua Stock + Versioned Cache + Rate Limit)"]
    DB["Neon PostgreSQL (Prisma + FOR UPDATE + FTS + Triggers)"]
    Stripe["Stripe & Connect (Checkout, Webhooks, Transfers, Refunds)"]
    IK["ImageKit (Upload, WebP CDN, Cleanup)"]
    Inngest["Inngest (User Sync + Coupon Expiry)"]

    User --> MW --> App
    App --> Redis
    App --> DB
    App --> Stripe
    App --> IK
    App --> Inngest
    Stripe -- "Signed Webhooks (/api/stripe)" --> App
    Inngest --> DB
```

---

## 4. Roles, Authentication & Authorization (RBAC)

- **Global Middleware (`middleware.ts`):** Runs `clerkMiddleware()` to attach auth context across pages and `/api/*`.
- **Shopper:** Default authenticated Clerk user (`userId`). Private routes scope all queries by `userId` (orders, addresses, cart, ratings, cancellation).
- **Vendor (Seller):** Verified by `middlewares/authSeller.js` checking Prisma `user.store.status === "approved"`. Enforced on the server in `app/store/layout.jsx` and independently on every `/api/store/*` route.
- **Admin:** Verified by `middlewares/authAdmin.js` reading `role === "admin"` directly from Clerk JWT `sessionClaims` (`metadata` / `publicMetadata` / `public_metadata`) with zero extra Clerk API calls. Enforced on the server in `app/admin/layout.jsx` and independently on every `/api/admin/*` route.

---

## 5. Inventory, Triggers & Order State Machine

- **Separated Stock vs. Pause Flags (`Product`):**
  - `stockQuantity Int @default(0)` with PostgreSQL `CHECK ("stockQuantity" >= 0)`.
  - `inStock Boolean @default(true)` derived exclusively from `stockQuantity > 0` by the `sync_product_in_stock()` DB trigger (`BEFORE INSERT OR UPDATE OF "stockQuantity", "inStock"`).
  - `isPaused Boolean @default(false)` controlled exclusively by sellers via `/api/store/stock-toggle` and `PATCH /api/store/product`. Replenishing stock never auto-unpauses a paused product.
- **Redis Atomic Reservation (`lib/inventory.js`):** Runs a single Lua script (`DECRBY` if `>= qty`) before PostgreSQL locking, with safe fallback to PostgreSQL on Redis errors.
- **Order State Machine (`lib/orderStateMachine.js`):**
  - `ORDER_PLACED` → `PROCESSING` | `CANCELLED`
  - `PROCESSING` → `SHIPPED` | `CANCELLED`
  - `SHIPPED` → `DELIVERED`
  - `DELIVERED` / `CANCELLED` → terminal
  - Customers can cancel only `ORDER_PLACED`; sellers/admins can cancel `ORDER_PLACED` or `PROCESSING`. Cancellation locks the `Order` row `FOR UPDATE`, restores stock exactly once (`inventoryRestored: true`), and issues idempotent Stripe refunds (`idempotencyKey: refund_${orderId}`) outside the DB transaction.

---

## 6. Search, Caching, Validation, Media & Audit Logging

- **Full-Text Search & Pagination (`app/api/products/route.js`):** Weighted PostgreSQL `tsvector` (`name` weight `A`, `description` weight `B`) maintained by `product_fts_update` trigger + GIN index, queried with `websearch_to_tsquery` and ranked by `ts_rank`. Supports category, price range, storeId, sort (`newest`, `price_asc`, `price_desc`, `rating`), and `page`/`limit` (max 50).
- **Versioned Catalog Cache (`lib/productCache.js`):** Caches `/api/products` responses in Upstash Redis (60s TTL) under `catalog:v<version>:...`. Mutations bump `catalog:version` via atomic `INCR`. Never used during checkout.
- **Validation & Standardized Responses:** Shared Zod schemas in `lib/validationSchemas.js` and consistent envelopes in `lib/apiResponse.js` (`{ success: true, data }` / `{ success: false, error: { code, message } }`).
- **ImageKit Safe Cleanup (`lib/imagekit.js`):** On product replace/delete, removes old ImageKit files only when no other product references the URL, swallowing cleanup errors.
- **Audit Logging (`lib/audit.js`):** Records seller, admin, and inventory/order actions in `AuditLog`, stripping sensitive keys (`password`, `secret`, `token`, `apiKey`, `email`, `phone`, `card`, `stripeAccountId`).

---

## 7. Known Trade-Offs & Technical Decisions


1. **Synchronous Server Actions vs Webhook-Driven Completion**:
   - *Decision*: Orders are provisioned synchronously in a locked transaction, but payment confirmation and seller payouts are strictly driven asynchronously by Stripe webhooks.
   - *Rationale*: Prevents distributed transactions across network boundaries. The client polls `/api/orders/verify-payment` rather than trusting client-side success redirects, ensuring orders only display as paid once the database has committed the verified Stripe event.

2. **Single Image Upload Worker vs Microservice**:
   - *Decision*: Image transformation and hosting are offloaded directly to ImageKit via authenticated upload buffers.
   - *Rationale*: Keeps the Next.js runtime stateless and avoids server-side image processing memory spikes (e.g. sharp/imagemagick) in serverless Lambda functions.

3. **PostgreSQL Authoritative Stock + Redis Lua Layer**:
   - *Decision*: Redis accelerates concurrent reservation checks via Lua while PostgreSQL remains the durable source of truth with `SELECT ... FOR UPDATE` and `CHECK >= 0`.
   - *Rationale*: Guarantees zero overselling even if Redis is unavailable or restarts.

4. **Versioned Cache Invalidation vs Wildcard Scans**:
   - *Decision*: Bumping a single `catalog:version` integer invalidates all catalog list cache keys in `O(1)`.
   - *Rationale*: Avoids blocking Redis with `KEYS *` scans across serverless instances.
