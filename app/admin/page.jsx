'use client'

import Loading from "@/components/Loading"
import OrdersAreaChart from "@/components/OrdersAreaChart"
import { useAuth } from "@clerk/nextjs"
import axios from "axios"
import {
    CircleDollarSignIcon,
    LandmarkIcon,
    RefreshCcwIcon,
    ShoppingBasketIcon,
    StoreIcon,
    TagsIcon,
    WalletIcon,
} from "lucide-react"
import { useEffect, useState } from "react"
import toast from "react-hot-toast"

export default function AdminDashboard() {
    const { getToken } = useAuth()
    const currency = process.env.NEXT_PUBLIC_CURRENCY_SYMBOL || '$'

    const [loading, setLoading] = useState(true)
    const [dashboardData, setDashboardData] = useState({
        products: 0,
        revenue: "0.00",
        grossSales: "0.00",
        totalRefunds: "0.00",
        netSales: "0.00",
        platformCommission: "0.00",
        vendorEarnings: "0.00",
        totalTransferred: "0.00",
        pendingTransferAmount: "0.00",
        pendingTransfersCount: 0,
        failedTransfersCount: 0,
        reversedTransfersCount: 0,
        orders: 0,
        stores: 0,
        allOrders: [],
    })

    const dashboardCardsData = [
        { title: 'Gross Sales', value: `${currency}${dashboardData.grossSales ?? dashboardData.revenue}`, icon: CircleDollarSignIcon },
        { title: 'Refunds', value: `${currency}${dashboardData.totalRefunds ?? "0.00"}`, icon: RefreshCcwIcon },
        { title: 'Net Sales', value: `${currency}${dashboardData.netSales ?? dashboardData.revenue}`, icon: CircleDollarSignIcon },
        { title: 'Platform Commission (10%)', value: `${currency}${dashboardData.platformCommission ?? "0.00"}`, icon: LandmarkIcon },
        { title: 'Vendor Earnings (90%)', value: `${currency}${dashboardData.vendorEarnings ?? "0.00"}`, icon: WalletIcon },
        { title: 'Transferred to Connect', value: `${currency}${dashboardData.totalTransferred ?? "0.00"}`, icon: WalletIcon },
        { title: 'Pending Transfers', value: `${currency}${dashboardData.pendingTransferAmount ?? "0.00"}`, icon: RefreshCcwIcon },
        { title: 'Total Orders', value: dashboardData.orders, icon: TagsIcon },
        { title: 'Total Stores', value: dashboardData.stores, icon: StoreIcon },
        { title: 'Total Products', value: dashboardData.products, icon: ShoppingBasketIcon },
    ]

    const fetchDashboardData = async () => {
        try {
            const token = await getToken()
            const { data } = await axios.get('/api/admin/dashboard', {
                headers: { Authorization: `Bearer ${token}` },
            })
            setDashboardData(data.dashboardData)
        } catch (error) {
            toast.error(error?.response?.data?.error || error.message)
        }
        setLoading(false)
    }

    useEffect(() => {
        fetchDashboardData()
    }, [])

    if (loading) return <Loading />

    return (
        <div className="text-slate-500">
            <h1 className="text-2xl">
                Admin <span className="text-slate-800 font-medium">Dashboard</span>
            </h1>

            {/* Financial & Operational Cards */}
            <div className="flex flex-wrap gap-5 my-10 mt-4">
                {dashboardCardsData.map((card, index) => (
                    <div key={index} className="flex items-center gap-8 border border-slate-200 p-3 px-6 rounded-lg min-w-52 justify-between">
                        <div className="flex flex-col gap-2 text-xs">
                            <p>{card.title}</p>
                            <b className="text-xl font-medium text-slate-700">{card.value}</b>
                        </div>
                        <card.icon size={42} className="w-10 h-10 p-2 text-slate-400 bg-slate-100 rounded-full shrink-0" />
                    </div>
                ))}
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 mb-6 text-xs text-slate-600">
                Stripe Connect Transfer Status — Pending: <strong>{dashboardData.pendingTransfersCount || 0}</strong> | Failed:{' '}
                <strong className="text-red-600">{dashboardData.failedTransfersCount || 0}</strong> | Reversed:{' '}
                <strong>{dashboardData.reversedTransfersCount || 0}</strong>. Transfers move funds to connected Stripe balances; bank payouts follow Stripe&apos;s payout schedule.
            </div>

            {/* Area Chart */}
            <OrdersAreaChart allOrders={dashboardData.allOrders} />
        </div>
    )
}
