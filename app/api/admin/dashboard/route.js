import { computeFinancialSummary } from "@/lib/financials";
import { prisma } from "@/lib/prisma";
import authAdmin from "@/middlewares/authAdmin";
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

// Get platform-wide financial and operational metrics for Admin Dashboard
export async function GET() {
    try {
        const { userId, sessionClaims } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const isAdmin = await authAdmin(userId, sessionClaims);
        if (!isAdmin) {
            return NextResponse.json({ error: "not authorized" }, { status: 401 });
        }

        const [stores, products, allRelevantOrders] = await Promise.all([
            prisma.store.count(),
            prisma.product.count(),
            prisma.order.findMany({
                where: {
                    OR: [
                        { paymentMethod: "COD" },
                        { AND: [{ paymentMethod: "STRIPE" }, { isPaid: true }] },
                    ],
                },
                select: {
                    createdAt: true,
                    total: true,
                    status: true,
                    isPaid: true,
                    paymentMethod: true,
                    platformFee: true,
                    vendorAmount: true,
                    transferStatus: true,
                    refundStatus: true,
                },
                orderBy: { createdAt: "desc" },
            }),
        ]);

        const financials = computeFinancialSummary(allRelevantOrders);
        const chartOrders = allRelevantOrders
            .filter((o) => o.status !== "CANCELLED")
            .map((o) => ({ createdAt: o.createdAt, total: o.total }));

        const dashboardData = {
            orders: financials.totalOrders,
            stores,
            products,
            revenue: financials.netSales.toFixed(2),
            grossSales: financials.grossSales.toFixed(2),
            totalRefunds: financials.totalRefunds.toFixed(2),
            netSales: financials.netSales.toFixed(2),
            platformCommission: financials.platformCommission.toFixed(2),
            vendorEarnings: financials.vendorEarnings.toFixed(2),
            totalTransferred: financials.totalTransferred.toFixed(2),
            pendingTransferAmount: financials.pendingTransferAmount.toFixed(2),
            pendingTransfersCount: financials.pendingTransfersCount,
            failedTransfersCount: financials.failedTransfersCount,
            reversedTransfersCount: financials.reversedTransfersCount,
            allOrders: chartOrders,
        };

        return NextResponse.json({ dashboardData });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
