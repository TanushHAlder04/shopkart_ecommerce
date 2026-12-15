import authAdmin from "@/middlewares/authAdmin"
import { auth } from '@clerk/nextjs/server';
import { NextResponse } from "next/server"


//Auth Admin
export async function GET(request){
    try {
        const { userId, sessionClaims } = await auth()
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const isAdmin = await authAdmin(userId, sessionClaims)

        if(!isAdmin){
            return NextResponse.json({error: 'not authorized'},{status: 401})
        }

        return NextResponse.json({isAdmin})

    } catch (error) {
        console.error(error);
        return NextResponse.json({error: error.code || error.message}, {status:400})
    }
}