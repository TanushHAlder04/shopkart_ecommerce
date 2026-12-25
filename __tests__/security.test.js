import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock clerk auth
vi.mock("@clerk/nextjs/server", () => ({
    auth: vi.fn(),
}));

// Mock authSeller middleware
vi.mock("@/middlewares/authSeller", () => ({
    default: vi.fn(),
}));

// Mock prisma
vi.mock("@/lib/prisma", () => ({
    prisma: {
        order: { findMany: vi.fn(), count: vi.fn() },
        product: { findMany: vi.fn(), count: vi.fn() },
        rating: { findMany: vi.fn() },
        address: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    },
}));

import { auth } from "@clerk/nextjs/server";
import authAdmin from "@/middlewares/authAdmin";
import authSeller from "@/middlewares/authSeller";
import { prisma } from "@/lib/prisma";
import { GET as getStoreDashboard } from "@/app/api/store/dashboard/route";
import { GET as getAddresses, POST as postAddress, PATCH as patchAddress, DELETE as deleteAddress } from "@/app/api/address/route";
import { GET as getOrders } from "@/app/api/orders/route";
import { GET as getIsAdmin } from "@/app/api/admin/is-admin/route";

describe("Tier 1 Security & Authorization Unit Tests", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe("Store Dashboard Route (/api/store/dashboard)", () => {
        it("should return 401 Unauthorized when userId is missing", async () => {
            auth.mockResolvedValue({ userId: null });
            const req = new Request("http://localhost:3000/api/store/dashboard");
            const res = await getStoreDashboard(req);
            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toBe("Unauthorized");
        });

        it("should return 401 Not authorized as seller when storeId is missing", async () => {
            auth.mockResolvedValue({ userId: "user_non_seller" });
            authSeller.mockResolvedValue(null);

            const req = new Request("http://localhost:3000/api/store/dashboard");
            const res = await getStoreDashboard(req);
            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toBe("Not authorized as seller");
        });
    });

    describe("Address Routes (/api/address)", () => {
        it("should return 401 on GET when unauthenticated", async () => {
            auth.mockResolvedValue({ userId: null });
            const req = new Request("http://localhost:3000/api/address");
            const res = await getAddresses(req);
            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toBe("Unauthorized");
        });

        it("should return 401 on POST when unauthenticated", async () => {
            auth.mockResolvedValue({ userId: null });
            const req = new Request("http://localhost:3000/api/address", {
                method: "POST",
                body: JSON.stringify({ address: { city: "Austin" } }),
            });
            const res = await postAddress(req);
            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toBe("Unauthorized");
        });

        it("should whitelist fields on POST and reject missing required fields", async () => {
            auth.mockResolvedValue({ userId: "user_1" });
            const badReq = new Request("http://localhost:3000/api/address", {
                method: "POST",
                body: JSON.stringify({ address: { city: "Austin" } }),
            });
            const badRes = await postAddress(badReq);
            expect(badRes.status).toBe(400);

            prisma.address.create.mockResolvedValue({ id: "addr_1", userId: "user_1", name: "Jane" });
            const goodReq = new Request("http://localhost:3000/api/address", {
                method: "POST",
                body: JSON.stringify({
                    address: {
                        name: "Jane",
                        email: "jane@example.com",
                        street: "123 Main St",
                        city: "Austin",
                        state: "TX",
                        zip: "78701",
                        country: "US",
                        phone: "555-1234",
                        userId: "attacker_id",
                        extraField: "ignored",
                    },
                }),
            });
            const goodRes = await postAddress(goodReq);
            expect(goodRes.status).toBe(200);
            expect(prisma.address.create).toHaveBeenCalledWith({
                data: {
                    name: "Jane",
                    email: "jane@example.com",
                    street: "123 Main St",
                    city: "Austin",
                    state: "TX",
                    zip: "78701",
                    country: "US",
                    phone: "555-1234",
                    userId: "user_1",
                },
            });
        });

        it("should enforce auth and ownership on PATCH", async () => {
            auth.mockResolvedValue({ userId: null });
            const unauthRes = await patchAddress(
                new Request("http://localhost:3000/api/address", {
                    method: "PATCH",
                    body: JSON.stringify({ id: "addr_1", address: { city: "Dallas" } }),
                })
            );
            expect(unauthRes.status).toBe(401);

            auth.mockResolvedValue({ userId: "user_1" });
            prisma.address.findFirst.mockResolvedValue(null);
            const notFoundRes = await patchAddress(
                new Request("http://localhost:3000/api/address", {
                    method: "PATCH",
                    body: JSON.stringify({ id: "addr_other", address: { city: "Dallas" } }),
                })
            );
            expect(notFoundRes.status).toBe(404);

            prisma.address.findFirst.mockResolvedValue({ id: "addr_1", userId: "user_1" });
            prisma.address.update.mockResolvedValue({ id: "addr_1", city: "Dallas" });
            const okRes = await patchAddress(
                new Request("http://localhost:3000/api/address", {
                    method: "PATCH",
                    body: JSON.stringify({ id: "addr_1", address: { city: "Dallas", userId: "attacker" } }),
                })
            );
            expect(okRes.status).toBe(200);
            expect(prisma.address.update).toHaveBeenCalledWith({
                where: { id: "addr_1" },
                data: { city: "Dallas" },
            });
        });

        it("should enforce auth and ownership on DELETE", async () => {
            auth.mockResolvedValue({ userId: null });
            const unauthRes = await deleteAddress(
                new Request("http://localhost:3000/api/address?id=addr_1", { method: "DELETE" })
            );
            expect(unauthRes.status).toBe(401);

            auth.mockResolvedValue({ userId: "user_1" });
            prisma.address.findFirst.mockResolvedValue(null);
            const notFoundRes = await deleteAddress(
                new Request("http://localhost:3000/api/address?id=addr_other", { method: "DELETE" })
            );
            expect(notFoundRes.status).toBe(404);

            prisma.address.findFirst.mockResolvedValue({ id: "addr_1", userId: "user_1" });
            prisma.address.delete.mockResolvedValue({ id: "addr_1" });
            const okRes = await deleteAddress(
                new Request("http://localhost:3000/api/address?id=addr_1", { method: "DELETE" })
            );
            expect(okRes.status).toBe(200);
            expect(prisma.address.delete).toHaveBeenCalledWith({ where: { id: "addr_1" } });
        });
    });

    describe("Orders Route (/api/orders)", () => {
        it("should return 401 on GET when unauthenticated", async () => {
            auth.mockResolvedValue({ userId: null });
            const req = new Request("http://localhost:3000/api/orders");
            const res = await getOrders(req);
            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.success).toBe(false);
            expect(body.error.code).toBe("UNAUTHORIZED");
            expect(body.error.message).toBe("Unauthorized");
        });
    });

    describe("Admin Auth via Clerk publicMetadata (sessionClaims)", () => {
        it("returns false when userId is missing", async () => {
            expect(await authAdmin(null, { metadata: { role: "admin" } })).toBe(false);
        });

        it("returns true when sessionClaims.metadata.role is admin", async () => {
            expect(await authAdmin("user_admin", { metadata: { role: "admin" } })).toBe(true);
        });

        it("returns true when sessionClaims.publicMetadata.role is admin", async () => {
            expect(await authAdmin("user_admin", { publicMetadata: { role: "admin" } })).toBe(true);
        });

        it("returns false when role is not admin", async () => {
            expect(await authAdmin("user_shopper", { metadata: { role: "shopper" } })).toBe(false);
        });

        it("GET /api/admin/is-admin returns 401 when unauthenticated", async () => {
            auth.mockResolvedValue({ userId: null, sessionClaims: null });
            const req = new Request("http://localhost:3000/api/admin/is-admin");
            const res = await getIsAdmin(req);
            expect(res.status).toBe(401);
        });

        it("GET /api/admin/is-admin returns 200 when sessionClaims has admin role", async () => {
            auth.mockResolvedValue({
                userId: "user_admin",
                sessionClaims: { metadata: { role: "admin" } },
            });
            const req = new Request("http://localhost:3000/api/admin/is-admin");
            const res = await getIsAdmin(req);
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.isAdmin).toBe(true);
        });
    });
});
