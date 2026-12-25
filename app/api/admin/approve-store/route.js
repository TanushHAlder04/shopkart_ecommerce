import { recordAuditLog } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { invalidateProductCache } from "@/lib/productCache"
import authAdmin from "@/middlewares/authAdmin"
import { auth } from '@clerk/nextjs/server';
import { NextResponse } from "next/server"


//Approve Seller
export async function POST(request) {
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if (!isAdmin) {
            return NextResponse.json({ error: 'not authorized' }, { status: 401 })
        }

        const { storeId, status } = await request.json()

        if (status == 'approved') {
            await prisma.store.update({
                where: { id: storeId },
                data: { status: "approved", isActive: true }
            })
            await invalidateProductCache()
            await recordAuditLog({
                actorId: userId,
                actorRole: "admin",
                action: "STORE_APPROVED",
                resourceType: "Store",
                resourceId: storeId,
                details: { status: "approved", isActive: true }
            })
        }
        else if (status == 'rejected') {
            await prisma.store.update({
                where: { id: storeId },
                data: { status: "rejected" }
            })
            await invalidateProductCache()
            await recordAuditLog({
                actorId: userId,
                actorRole: "admin",
                action: "STORE_REJECTED",
                resourceType: "Store",
                resourceId: storeId,
                details: { status: "rejected" }
            })
        }

        return NextResponse.json({ message: status + 'successfully' })

    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 })

    }
}

//Get all pending and rejected stores  
export async function GET(request) {
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if (!isAdmin) {
            return NextResponse.json({ error: 'not authorized' }, { status: 401 })
        }

        const stores = await prisma.store.findMany({
            where: { status: { in: ["pending", "rejected"] } },
            include: { user: true }
        })

        return NextResponse.json({ stores })

    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 })
    }
}

