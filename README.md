# 🛒 ShopKart — Multi-Vendor E-Commerce Platform

[![CI](https://github.com/TanushHAlder04/shopkart_ecommerce/actions/workflows/ci.yml/badge.svg)](https://github.com/TanushHAlder04/shopkart_ecommerce/actions/workflows/ci.yml)
**Live Demo:** <!-- Replace with your deployed Vercel URL --> [https://shopkart-ecommerce-five.vercel.app/](https://shopkart-ecommerce-five.vercel.app/)


A full-stack, production-style multi-vendor e-commerce platform built with Next.js 15, Prisma, PostgreSQL, Clerk, Stripe Connect, and Upstash Redis, focusing on marketplace architecture, concurrency control, payment workflows, and secure RBAC.


---

## 📑 Table of Contents

- [Overview](#-overview)
- [Key Architectural Highlights](#-key-architectural-highlights)
- [Features](#-features)
- [Tech Stack](#-tech-stack)
- [Database Architecture](#-database-architecture)
- [API Reference](#-api-reference)
- [Prerequisites](#-prerequisites)
- [Installation & Setup](#-installation--setup)
- [Environment Configuration](#-environment-configuration)
- [Usage & User Flows](#-usage--user-flows)
- [Testing & Quality Assurance](#-testing)
- [Project Structure](#-project-structure)
- [Future Scope](#-future-scope)
- [License](#-license)
- [Contact](#-contact)

---

## 🌐 Overview

**ShopKart** solves the fundamental challenges of multi-vendor digital commerce: race-condition inventory overselling during traffic spikes, multi-seller automated revenue splits, distributed rate limiting against bots, and transactional webhook idempotency.

The platform provides dedicated experiences for **Shoppers**, **Vendors (Store Owners)**, and **Platform Administrators**, providing end-to-end workflows from storefront setup to product delivery and automated payouts.

```mermaid
flowchart LR
    User["Browser (Shopper / Vendor / Admin)"] --> App["Next.js 15 App Router"]
    App --> Clerk["Clerk Auth & RBAC"]
    App --> Redis["Upstash Redis (Lua + Cache + Rate Limit)"]
    App --> DB["Neon PostgreSQL (Prisma + FOR UPDATE)"]
    App --> Stripe["Stripe Connect (Checkout + Transfers)"]
    Stripe -- "Dual-Secret Webhooks" --> App
    App --> IK["ImageKit CDN"]
    App --> Inngest["Inngest Jobs"]
```

---

## ⚡ Key Architectural Highlights

### 1. Concurrency & Overselling Protection (Redis Lua + `SELECT ... FOR UPDATE`)
- Eliminates inventory race conditions during flash sales using integer `stockQuantity` (with DB `CHECK ("stockQuantity" >= 0)`).
- Attempts atomic reservation via an Upstash Redis Lua script (`lib/inventory.js`), falling back safely to PostgreSQL when Redis is unavailable.
- Locks product rows in deterministic sorted ID order using PostgreSQL **row-level locks** (`SELECT FOR UPDATE`) within an atomic Prisma transaction.
- Inventory is reserved prior to initiating Stripe Checkout sessions. If session creation fails or expires, an automated rollback restores inventory.
- Separate `isPaused` seller pause flag ensures the `sync_product_in_stock` DB trigger derives `inStock` strictly from `stockQuantity > 0` without overriding seller pauses.

### 2. Multi-Vendor Payout Splitting (Stripe Connect)
- Implements Stripe **Separate Charges and Transfers** (`stripe.transfers.create`).
- Single customer checkouts containing items from multiple independent vendors automatically deduct the platform commission (e.g., 10%) and route net proceeds directly to respective seller connected accounts (`stripeAccountId`).

### 3. Webhook Idempotency & Automated Stock Restoration
- **Idempotency**: Processed webhook event IDs are persisted in a `StripeEvent` table to ensure strict `at-most-once` execution and prevent double fulfillment.
- **Auto-Restoration**: Background listeners on `checkout.session.expired` and `payment_intent.payment_failed` release reserved stock and cancel stale draft orders.

### 4. Distributed Sliding-Window Rate Limiting (Upstash Redis)
- Protects critical write endpoints using `@upstash/ratelimit` with `Ratelimit.slidingWindow()`, partitioned by Clerk `userId`:
  - **Store Applications**: `3 requests / 24 hours`
  - **Coupon Verifications**: `5 requests / 10 seconds`
  - **Product Reviews**: `10 requests / 1 hour`

### 5. PostgreSQL Native Full-Text Search
- High-performance keyword search utilizing PostgreSQL `tsvector` and `websearch_to_tsquery` indexed across product names, descriptions, and categories, ranked via `ts_rank`.

---

## ✨ Features

### 🛍️ Shopper Experience
- **Instant Catalog Search**: Weighted PostgreSQL full-text search with single-category and min/max price filtering, sorting (`newest`, `price_asc`, `price_desc`, `rating`), and server-side pagination.
- **Persistent Cart**: Global cart state with `localStorage` guest-cart merge on sign-in, synced via Redux Toolkit and server-validated `/api/cart`.
- **Flexible Checkout**: Supports **Stripe Card Checkout** and **Cash on Delivery (COD)** with server-side price, coupon, and shipping calculation.
- **Address Management**: Full create, edit, and delete delivery addresses with ownership checks.
- **Member Plus Subscriptions**: Automated shipping fee waiver rules ($5 base shipping waived).
- **Coupons & Promotions**: Dynamic discount calculations with targeted constraints (New Users, Plus Members, or either when both flags are enabled, plus Expiration dates).
- **Order Tracking, Cancellation & Verified Reviews**: Paginated order tracking, customer cancellation on `ORDER_PLACED` orders, and verified buyer star ratings (1–5) with optional written reviews restricted strictly to `DELIVERED` orders containing the purchased product.

### 🏪 Vendor / Store Owner Portal
- **Merchant Onboarding**: Custom storefront setup (branding, ImageKit-optimized logo, unique `/shop/[username]` path slug).
- **Stripe Express Onboarding**: Seamless merchant identity verification and direct bank account payouts.
- **Inventory & Catalog Management**: Full product CRUD (`POST`/`GET`/`PATCH`/`DELETE`), integer `stockQuantity`, separate `isPaused` availability toggle, WebP image pipeline with safe orphan cleanup, and pricing validation.
- **Store Analytics & Fulfillment**: Paginated, store-scoped order management enforcing an explicit state machine (`ORDER_PLACED` → `PROCESSING` → `SHIPPED` → `DELIVERED`, with `CANCELLED` rules and idempotent stock restoration/refunds).

### 🛡️ Platform Admin Dashboard
- **Executive Metrics**: Visual metrics via Recharts powered by shared integer-cent `lib/financials.js` covering gross sales, refunds, net sales, 10% platform commission, 90% vendor earnings, Connect transfers, pending/failed/reversed transfer counts, total stores, and total products.
- **Store Moderation**: Review, approve, reject, or suspend vendor storefronts.
- **Coupon Lifecycle Management**: Create, list, and delete sitewide or user-targeted discount campaigns (with automatic expiry via Inngest).

---

## 🛠️ Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend Framework** | [Next.js 15.5 (App Router)](https://nextjs.org/) | Hybrid SSR/SSG, React Server Components, Turbopack |
| **UI Library & Styling** | [React 19](https://react.dev/), [Tailwind CSS v4](https://tailwindcss.com/) | Responsive UI, atomic styling, modern layout |
| **Icons & Charts** | [Lucide React](https://lucide.dev/), [Recharts](https://recharts.org/) | SVG icons and responsive analytics charts |
| **State Management** | [Redux Toolkit](https://redux-toolkit.js.org/) | Global cart state, toast notifications, client cache |
| **Authentication** | [Clerk Auth](https://clerk.com/) | Multi-session user auth, protected middleware routes |
| **Database & ORM** | [Neon PostgreSQL](https://neon.tech/), [Prisma 7](https://www.prisma.io/) | Serverless relational SQL with `@prisma/adapter-neon` |
| **Payments & Payouts**| [Stripe Node SDK](https://stripe.com/) | Hosted Checkout, Stripe Connect Express, Webhooks |
| **Rate Limiting & Cache** | [Upstash Redis](https://upstash.com/) | Distributed sliding-window limiter, Lua stock reservation, versioned catalog cache |
| **Validation** | [Zod](https://zod.dev/) | Shared runtime schemas for API payloads and query parameters |
| **Media CDN** | [ImageKit](https://imagekit.io/) | Real-time image optimization, WebP compression, CDN |
| **Async Workflows** | [Inngest](https://www.inngest.com/) | Background event handling and automated job queues |
| **Testing & E2E** | [Vitest](https://vitest.dev/), [Playwright](https://playwright.dev/) | Unit calculations, webhook simulation, browser E2E flows |

---


## 🗄️ Database Architecture

Core data entities configured in [`prisma/schema.prisma`](./prisma/schema.prisma):

```mermaid
erDiagram
    User ||--o{ Order : places
    User ||--o{ Rating : writes
    User ||--o{ Address : has
    User ||--o| Store : owns
    Store ||--o{ Product : offers
    Store ||--o{ Order : fulfills
    Product ||--o{ OrderItem : includes
    Product ||--o{ Rating : receives
    Order ||--|{ OrderItem : contains
    Order ||--|| Address : delivers_to
    Coupon ||--o{ Order : applies_to
```

### Model Definitions

* **`User`**: Core account entity managed alongside Clerk ID, containing serialized cart state, addresses, orders, and store references.
* **`Store`**: Multi-vendor storefront entity with verification status (`pending`, `approved`, `rejected`), custom username, and linked `stripeAccountId`.
* **`Product`**: Store items with pricing (`mrp`, `price`), WebP image array, integer `stockQuantity` (`CHECK >= 0`), DB-derived `inStock`, seller-controlled `isPaused`, and weighted PostgreSQL full-text search vector (`fts`).
* **`Order` & `OrderItem`**: Checkout record tracking `subtotal`, `discountAmount`, `shippingFee`, `taxAmount`, `total`, payment method (`COD` or `STRIPE`), `paymentIntentId`, status (`ORDER_PLACED`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `CANCELLED`), cancellation/refund idempotency fields, address, coupon snapshots, and line items.
* **`Rating`**: Verified product reviews (1–5 stars) uniquely constrained by `[userId, productId, orderId]`.
* **`Coupon`**: Discount definitions with rule-based flags (`forNewUser`, `forMember`, `isPublic`, `expiresAt`).
* **`StripeEvent`**: Webhook idempotency ledger logging Stripe event IDs.
* **`AuditLog`**: Sanitized audit trail for seller, admin, and inventory/order actions.

---

## 🔌 API Reference

### Public & Shopper Endpoints

| Method | Endpoint | Description | Access | Rate Limit |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/products` | Retrieve paginated catalog with FTS (`?search=`), category, price, storeId, and sort | Public | Public |
| `GET` / `POST` | `/api/cart` | Load or persist user cart with Zod and live DB stock/pause validation | Authenticated | Protected |
| `POST` | `/api/coupon` | Validate and compute discount for a coupon code | Authenticated | `5 req / 10s` |
| `Action` | `placeOrderAction` | Atomic checkout Server Action (Redis Lua + `SELECT FOR UPDATE`) | Authenticated | Protected |
| `GET` | `/api/orders` | Retrieve paginated authenticated customer's order history | Authenticated | Protected |
| `POST` | `/api/orders/cancel` | Cancel customer order (`ORDER_PLACED` only) with stock restore & refund | Authenticated | Protected |
| `GET` | `/api/orders/verify-payment` | Verify order payment status for post-checkout polling | Authenticated | Protected |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/address` | Full CRUD for customer delivery addresses with field whitelisting | Authenticated | Standard |
| `GET` / `POST` | `/api/rating` | Submit verified buyer rating (`DELIVERED` + purchased product + owner) | Authenticated | `10 req / 1 hr` |

### Vendor & Store Endpoints

| Method | Endpoint | Description | Access | Rate Limit |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/store/data` | Fetch public storefront info and available (non-paused, in-stock) products | Public | Public |
| `GET` | `/api/store/is-seller` | Check whether the current user owns an approved store | Authenticated | Protected |
| `POST` | `/api/store/create` | Submit seller application and create vendor profile | Authenticated | `3 req / 24h` |
| `POST` | `/api/store/onboard` | Generate Stripe Connect Express onboarding link | Seller | Authenticated |
| `GET` | `/api/store/dashboard` | Fetch store-specific metrics, earnings, and order summary | Seller | Authenticated |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/store/product` | Full seller product CRUD with ownership checks and ImageKit cleanup | Seller | Authenticated |
| `POST` | `/api/store/stock-toggle` | Pause/unpause (`isPaused`) or update integer `stockQuantity` | Seller | Authenticated |
| `GET` / `POST` | `/api/store/orders` | List paginated store orders and update status via state machine | Seller | Authenticated |

### Admin & Webhook Endpoints

| Method | Endpoint | Description | Access | Rate Limit |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/stripe` | Dual-secret webhook (`checkout.session.*`, `payment_intent.payment_failed`, `charge.refunded`, `transfer.*`, `account.updated`) | Stripe Signature | Public |
| `POST` | `/api/stripe/connect` | Optional dedicated Stripe Connect webhook (`account.updated`) | Connect Signature | Public |
| `GET` | `/api/inngest` | Inngest event webhook endpoint (`GET` / `POST` / `PUT`) | Inngest Signing Key | Public |
| `GET` | `/api/admin/is-admin` | Check whether the current user has `publicMetadata.role === "admin"` | Admin | Admin-only |
| `GET` | `/api/admin/stores` | List all stores for moderation | Admin | Admin-only |
| `GET` | `/api/admin/dashboard`| Aggregate non-cancelled paid/COD order revenue, stores, and products | Admin | Admin-only |
| `POST` | `/api/admin/approve-store` | Approve or reject pending vendor applications | Admin | Admin-only |
| `POST` | `/api/admin/toggle-store`  | Toggle active/inactive status across storefronts | Admin | Admin-only |
| `GET` / `POST` / `DELETE` | `/api/admin/coupon` | List, create (Zod-validated), or delete platform promotional coupons | Admin | Admin-only |

---

## 📋 Prerequisites

Ensure the following runtimes and services are available:

- **Node.js**: `v18.18.0` or higher (`v20.x`+ recommended)
- **Package Manager**: `npm` (v9+) or `pnpm` / `yarn`
- **PostgreSQL**: Neon Serverless PostgreSQL instance or local PostgreSQL `15+`
- **External Accounts & Keys**:
  - [Clerk Dashboard](https://dashboard.clerk.com/) (User Authentication)
  - [Stripe Dashboard](https://dashboard.stripe.com/) (Payments & Stripe Connect)
  - [ImageKit.io](https://imagekit.io/) (Image hosting and transformations)
  - [Upstash Console](https://console.upstash.com/) (Serverless Redis)

---

## 🚀 Installation & Setup

### 1. Clone Repository

```bash
git clone https://github.com/TanushHAlder04/shopkart_ecommerce.git
cd shopkart_ecommerce
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Copy `.env.example` or create a `.env` file in the project root:

```bash
cp .env.example .env
```

Fill in all necessary secrets as described in the [Environment Configuration](#-environment-configuration) section.

### 4. Database Migration & Client Generation

Apply the SQL migrations (including triggers like `product_fts_update` and `sync_product_in_stock` plus `CHECK` constraints) and generate the Prisma Client:

```bash
npx prisma generate
npx prisma migrate deploy
```

> **Note:** Prefer `npx prisma migrate deploy` over `npx prisma db push` so custom PostgreSQL triggers (`product_fts_update`, `sync_product_in_stock`), `isPaused`, and `CHECK ("stockQuantity" >= 0)` constraints are applied consistently.

### 5. Run the Local Development Server

```bash
npm run dev
```

The application will be live at [http://localhost:3000](http://localhost:3000).

---

## ⚙️ Environment Configuration

Define the following environment variables in `.env` (or copy from `.env.example`):

```env
# ------------------------------------------------------------------------------
# 1. APPLICATION & CURRENCY SETTINGS
# ------------------------------------------------------------------------------
NEXT_PUBLIC_CURRENCY_SYMBOL='$'

# ------------------------------------------------------------------------------
# 2. ROLE-BASED ACCESS CONTROL (RBAC)
# ------------------------------------------------------------------------------
# Admin access is enforced via Clerk `publicMetadata: { "role": "admin" }`
# exposed on JWT `sessionClaims` (Dashboard -> Sessions -> Customize session token:
#   { "metadata": "{{user.public_metadata}}" }
# )

# ------------------------------------------------------------------------------
# 3. CLERK AUTHENTICATION
# ------------------------------------------------------------------------------
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="pk_test_..."
CLERK_SECRET_KEY="sk_test_..."

# ------------------------------------------------------------------------------
# 4. DATABASE CONFIGURATION (Neon PostgreSQL)
# ------------------------------------------------------------------------------
DATABASE_URL="postgresql://user:password@ep-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require"
DIRECT_URL="postgresql://user:password@ep-direct.us-east-1.aws.neon.tech/neondb?sslmode=require"

# ------------------------------------------------------------------------------
# 5. INNGEST EVENT SYSTEM & BACKGROUND WORKERS
# ------------------------------------------------------------------------------
INNGEST_EVENT_KEY="your_inngest_event_key"
INNGEST_SIGNING_KEY="signkey-prod-..."

# ------------------------------------------------------------------------------
# 6. IMAGEKIT CLOUD STORAGE & CDN
# ------------------------------------------------------------------------------
IMAGEKIT_PUBLIC_KEY="public_..."
IMAGEKIT_PRIVATE_KEY="private_..."
IMAGEKIT_URL_ENDPOINT="https://ik.imagekit.io/your_imagekit_id"

# ------------------------------------------------------------------------------
# 7. STRIPE & STRIPE CONNECT
# ------------------------------------------------------------------------------
STRIPE_SECRET_KEY="sk_test_..."
STRIPE_WEBHOOK_SECRET="whsec_..."
STRIPE_CONNECT_WEBHOOK_SECRET="whsec_..."

# ------------------------------------------------------------------------------
# 8. UPSTASH REDIS (RATE LIMITING & CACHING)
# ------------------------------------------------------------------------------
UPSTASH_REDIS_REST_URL="https://your-database.upstash.io"
UPSTASH_REDIS_REST_TOKEN="your_upstash_rest_token"
```

---

## 📖 Usage & User Flows

### Customer Purchase Flow
1. **Browse Catalog**: Visit `/` to browse products or search using the full-text search input.
2. **Manage Cart**: Add items to cart from the product view (`/product/[id]`).
3. **Apply Coupon**: Enter promotional codes at `/cart` to apply percentage discounts.
4. **Checkout**: Select shipping address and proceed via Stripe Checkout or Cash on Delivery.
5. **Review**: Once delivered, submit a star rating and verified buyer review from `/orders`.

### Vendor Store Onboarding
1. Navigate to `/create-store` and fill out store profile details and branding.
2. Complete **Stripe Connect Express** verification via `/api/store/onboard`.
3. Access the Seller Dashboard to upload products and monitor store orders.

### Local Stripe Webhook Forwarding
To test Stripe payments and automatic order fulfillment locally, forward webhooks using the Stripe CLI:

```bash
stripe listen --forward-to localhost:3000/api/stripe --forward-connect-to localhost:3000/api/stripe
```

---

## 📂 Project Structure

```text
shopkart_ecommerce/
├── __tests__/                          # Unit & integration test suites (Vitest)
│   ├── authRbac.integration.test.js    # RBAC & cross-tenant ownership tests
│   ├── catalogInventory.test.js        # Validation, cache, ImageKit, CRUD & Lua tests
│   ├── checkout.test.js                # Checkout computation & discount tests
│   ├── checkoutStock.test.js           # Atomic stock deduction & rollback tests
│   ├── concurrency.integration.test.js # Real Postgres + Redis concurrency tests
│   ├── financials.test.js              # Integer-cent split & dashboard summary tests
│   ├── orderLifecycle.test.js          # State machine, cart validation, pagination tests
│   ├── pauseAndRating.regression.test.js # P0 isPaused & P1 /api/rating regressions
│   ├── paymentsWebhooks.integration.test.js # Signatures, expiry restore, multi-vendor
│   ├── rateLimit.test.js               # Sliding-window fail-closed rate limit tests
│   ├── security.test.js                # Auth guards, publicMetadata, address CRUD tests
│   ├── stripeConnectSync.test.js       # Connect status map, webhook & API fallback tests
│   ├── unitBusinessLogic.test.js       # Zod schemas, refunds, cartSlice, authSeller
│   └── webhook.test.js                 # Stripe webhook idempotency & payout tests
├── app/                        # Next.js 15 App Router
│   ├── (public)/               # Publicly accessible routes
│   │   ├── cart/               # Cart page & checkout launcher
│   │   ├── create-store/       # Vendor onboarding form
│   │   ├── orders/             # Order history & review interface
│   │   ├── pricing/            # Membership & pricing plans
│   │   ├── product/            # Dynamic product detail pages
│   │   └── shop/               # Vendor storefront views
│   ├── actions/                # Next.js Server Actions
│   ├── admin/                  # Platform administration dashboard
│   ├── api/                    # REST API routes & webhook handlers
│   │   ├── admin/              # Admin-scoped API endpoints
│   │   ├── coupon/             # Coupon validation endpoints
│   │   ├── orders/             # Order creation & row-locking checkout
│   │   ├── products/           # Catalog & search endpoints
│   │   ├── rating/             # Review submission endpoints
│   │   ├── store/              # Merchant management endpoints
│   │   └── stripe/             # Stripe webhook processor
│   ├── store/                  # Vendor dashboard & product control
│   ├── layout.jsx              # Root application layout
│   └── page.jsx                # Global marketplace landing page
├── assets/                     # Static UI assets and brand media
├── components/                 # Reusable React UI components
├── configs/                    # Service configurations (ImageKit)
├── e2e/                        # Playwright end-to-end browser tests
│   ├── checkout.spec.js        # Checkout & Stripe Connect onboarding UI flows
│   ├── shopper.spec.js         # Shop filters, sort, pagination & out-of-stock UI
│   └── vendor-admin.spec.js    # Vendor order state-machine UI flow
├── inngest/                    # Inngest event definitions and functions
├── lib/                        # Utility functions, Prisma client, Redis
├── middlewares/                # Custom route protection and auth checks
├── prisma/                     # Database schema & migrations
│   └── schema.prisma           # Prisma schema definition
├── ARCHITECTURE.md             # System architecture & lifecycle guide
├── TESTING.md                  # Comprehensive QA & test plan
├── middleware.ts               # Next.js / Clerk edge middleware
├── package.json                # Project dependencies and script runner
├── playwright.config.js        # Playwright test configuration
└── vitest.config.mjs           # Vitest test runner configuration
```

---

## 🧪 Testing

ShopKart includes automated Vitest unit/integration suites, a real PostgreSQL + Redis concurrency integration suite, Playwright end-to-end browser specs, and a GitHub Actions CI workflow ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)).

For complete test procedures, environment isolation, and CI details, refer to [`TESTING.md`](./TESTING.md) and [`ARCHITECTURE.md`](./ARCHITECTURE.md).

```bash
# Run unit tests (Vitest)
npm run test:unit

# Run integration tests (Vitest)
npm run test:integration

# Run real concurrency test against a dedicated TEST database + Redis
RUN_INTEGRATION_TESTS=true DATABASE_URL="postgresql://..." npm run test:concurrency

# Run end-to-end browser tests (Playwright)
npm run test:e2e

# Open interactive Playwright UI
npm run test:e2e:ui

# Run unit + integration tests together
npm run test:all
```

---

## 🔮 Future Scope

- **Multi-Category Filtering & Cursor Pagination**: Support selecting multiple categories at once and cursor-based pagination for very large catalogs.
- **Admin Coupon Edit/Pause**: Add endpoints to edit/deactivate existing coupons on `/admin`.
- **Tax Engine Integration**: Wire Stripe Tax or regional GST/VAT rate tables into `lib/checkoutPricing.js` (currently defaults to `0`).
- **SKU / Product Variants**: Add per-variant attributes (size, color) and independent variant stock quantities.
- **Transfer Failure Retry Queue**: Use Inngest to retry failed post-payment `stripe.transfers.create` vendor payouts.
- **Guest Checkout & Wishlists**: Optional guest checkout flow and persistent shopper wishlists.
- **Complete Zod + `lib/apiResponse.js` Rollout**: Migrate remaining legacy routes (`/api/products`, `/api/address`, `/api/store/product`, `/api/admin/*`) to the standardized envelope.

---



## 📜 License

This project is licensed under the **MIT License**. See the [`LICENSE.md`](./LICENSE.md) file for complete details.

```text
MIT License
Copyright (c) 2025 Tanush Halder
```


---

## 📬 Contact & Support

* **Author**: Tanush Halder
* **GitHub**: [@TanushHAlder04](https://github.com/TanushHAlder04)

---

<div align="center">
  <sub>Built with ❤️ for modern high-scale e-commerce.</sub>
</div>
