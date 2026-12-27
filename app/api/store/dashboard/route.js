import { computeFinancialSummary } from "@/lib/financials";
import { prisma } from "@/lib/prisma";
import authSeller from "@/middlewares/authSeller";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

// Get Dashboard data for Seller (strictly scoped to the authenticated seller's store)
export async function GET() {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const storeId = await authSeller(userId);
        if (!storeId) {
            return NextResponse.json({ error: "Not authorized as seller" }, { status: 401 });
        }

        const [orders, products] = await Promise.all([
            prisma.order.findMany({
                where: {
                    storeId,
                    OR: [
                        { paymentMethod: "COD" },
                        { AND: [{ paymentMethod: "STRIPE" }, { isPaid: true }] },
                    ],
                },
            }),
            prisma.product.findMany({ where: { storeId } }),
        ]);

        const ratings = await prisma.rating.findMany({
            where: { productId: { in: products.map((product) => product.id) } },
            include: { user: true, product: true },
        });

        const financials = computeFinancialSummary(orders);

        const dashboardData = {
            ratings,
            totalOrders: financials.totalOrders,
            totalEarnings: financials.grossSales,
            totalRefunds: financials.totalRefunds,
            netSales: financials.netSales,
            totalPlatformFee: financials.platformCommission,
            vendorEarnings: financials.vendorEarnings,
            totalTransferred: financials.totalTransferred,
            pendingTransferAmount: financials.pendingTransferAmount,
            pendingTransfersCount: financials.pendingTransfersCount,
            failedTransfersCount: financials.failedTransfersCount,
            reversedTransfersCount: financials.reversedTransfersCount,
            totalProducts: products.length,
        };

        return NextResponse.json({ dashboardData });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
