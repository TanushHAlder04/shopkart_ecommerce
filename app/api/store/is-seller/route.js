import { prisma } from "@/lib/prisma"
import { syncConnectedAccountFromStripe } from "@/lib/stripeConnect"
import authSeller from "@/middlewares/authSeller"
import { auth } from '@clerk/nextjs/server';
import { NextResponse } from "next/server"


//Auth Seller
export async function GET(request){
    try {
        const { userId } = await auth()
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const isSeller = await authSeller(userId)

        if (!isSeller) {
            return NextResponse.json({error: 'not authorized'},{status:401})
        }

        const rawStoreInfo = await prisma.store.findUnique({
            where: {userId}
        })

        // Safe, throttled Stripe API fallback when status is still pending
        const storeInfo = rawStoreInfo
            ? await syncConnectedAccountFromStripe(rawStoreInfo)
            : null

        return NextResponse.json({isSeller ,storeInfo})

    } catch (error) {
        console.error(error);
        return NextResponse.json({error:error.code || error.message},{status:400})
    }

}
