import { prisma } from "@/lib/prisma";
import authSeller from "@/middlewares/authSeller";
import { auth } from '@clerk/nextjs/server';
import { NextResponse } from "next/server";

//Get Dashboard data for Seller ( total orders , total earnings , total products )
export async function GET(request){
    try {
        const { userId } = await auth()
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const storeId = await authSeller(userId)
        if (!storeId) {
            return NextResponse.json({ error: "Not authorized as seller" }, { status: 401 });
        }
        
        // Get valid (non-cancelled, paid Stripe or COD) orders for Seller
        const orders = await prisma.order.findMany({
            where: {
                storeId,
                status: { not: "CANCELLED" },
                OR: [
                    { paymentMethod: "COD" },
                    { AND: [{ paymentMethod: "STRIPE" }, { isPaid: true }] },
                ],
            },
        })

        //Get all orders with ratings for Seller
         const products = await prisma.product.findMany({ where: {storeId}})

          const ratings = await prisma.rating.findMany({ 
            where: {productId: {in: products.map(product => product.id)}},
            include: {user: true , product: true}        
        })

        const totalEarnings = parseFloat(orders.reduce((acc, order) => acc + Number(order.total || 0), 0).toFixed(2))
        const totalPlatformFee = parseFloat(orders.reduce((acc, order) => acc + Number(order.platformFee || 0), 0).toFixed(2))
        const totalTransferred = parseFloat(
            orders
                .filter((order) => order.transferStatus === "created")
                .reduce((acc, order) => acc + Number(order.vendorAmount || 0), 0)
                .toFixed(2)
        )
        const pendingTransfersCount = orders.filter(
            (order) => order.paymentMethod === "STRIPE" && order.isPaid && order.transferStatus === "pending"
        ).length
        const failedTransfersCount = orders.filter(
            (order) => order.transferStatus === "failed"
        ).length

        const dashboardData = {
            ratings,
            totalOrders: orders.length,
            totalEarnings,
            totalPlatformFee,
            totalTransferred,
            pendingTransfersCount,
            failedTransfersCount,
            totalProducts: products.length
        }

        return NextResponse.json({dashboardData});

    } catch (error) {
        console.error(error);
        return NextResponse.json({error:error.code || error.message},{status:400}) 
    }
}