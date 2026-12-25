import { recordAuditLog } from "@/lib/audit"
import { prisma } from "@/lib/prisma"
import { invalidateProductCache } from "@/lib/productCache"
import authAdmin from "@/middlewares/authAdmin"
import { auth } from '@clerk/nextjs/server';
import {  NextResponse } from "next/server"

//Toggle store is active  
export async function POST(request){
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if(!isAdmin){
            return NextResponse.json({error: 'not authorized'},{status: 401})
        }

        const{storeId} = await request.json()

        if(!storeId){
            return NextResponse.json({error:"missing storeId"},{status:400});
        }


        //Find the store
        const store = await prisma.store.findUnique({where:{id:storeId}})

        if(!store){
            return NextResponse.json({error:"store not found"},{status:400})
            }

            const updatedStore = await prisma.store.update({
                where:{id: storeId},
                data:{ isActive: !store.isActive}
            })

            await invalidateProductCache()
            await recordAuditLog({
                actorId: userId,
                actorRole: "admin",
                action: "STORE_STATUS_TOGGLED",
                resourceType: "Store",
                resourceId: storeId,
                details: { previousIsActive: store.isActive, newIsActive: updatedStore.isActive }
            })

            return NextResponse.json({message:"Store updated successfully"})

    } catch (error) {
        console.error(error);
        return NextResponse.json({error: error.code || error.message}, {status:400})
    }
}

