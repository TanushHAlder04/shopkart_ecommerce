import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { couponCreateSchema, formatZodError } from "@/lib/validationSchemas";
import authAdmin from "@/middlewares/authAdmin";
import { auth } from '@clerk/nextjs/server';
import { NextResponse } from "next/server";


//Add new coupon
export async function POST(request) {
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if (!isAdmin) {
            return NextResponse.json({ error: "Not Authorized" }, { status: 401 })
        }

        const body = await request.json().catch(() => null)
        const parsed = couponCreateSchema.safeParse(body?.coupon)
        if (!parsed.success) {
            return NextResponse.json({ error: formatZodError(parsed.error) }, { status: 400 })
        }

        const createdCoupon = await prisma.coupon.create({ data: parsed.data })
        // Run Inngest Scheduler Function to delete coupon on expiry
        await inngest.send({
            name: "app/coupon.expired",
            data: {
                code: createdCoupon.code,
                expires_at: createdCoupon.expiresAt,
            }
        })

        return NextResponse.json({ message: "Coupon Added Successfully", coupon: createdCoupon })

    } catch (error) {
        console.error(error)
        return NextResponse.json({ error: error.code || error.message }, { status: 400 })
    }
}

// Delete coupon /api/admin/coupon?code=COUPON_CODE
export async function DELETE(request) {
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if (!isAdmin) {
            return NextResponse.json({ error: "Not Authorized" }, { status: 401 })
        }

        const { searchParams } = new URL(request.url);
        const code = searchParams.get('code');

        if (!code) {
            return NextResponse.json({ error: "Coupon code is required" }, { status: 400 });
        }

        await prisma.coupon.deleteMany({ where: { code: code.toUpperCase() } });
        return NextResponse.json({ message: "Coupon Deleted Successfully" });

    } catch (error) {
        console.error(error)
        return NextResponse.json({ error: error.code || error.message }, { status: 400 })
    }
}

//Get all Coupons
export async function GET(request) {
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if (!isAdmin) {
            return NextResponse.json({ error: "Not Authorized" }, { status: 401 })
        }

        const coupons = await prisma.coupon.findMany({})
        return NextResponse.json({ coupons })

    } catch (error) {
        console.error(error)
        return NextResponse.json({ error: error.code || error.message }, { status: 400 })
    }
}