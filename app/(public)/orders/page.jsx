'use client'
import PageTitle from "@/components/PageTitle"
import { useCallback, useEffect, useState } from "react";
import OrderItem from "@/components/OrderItem";
import { useAuth, useUser } from "@clerk/nextjs";
import axios from "axios";
import toast from "react-hot-toast";
import { useRouter } from "next/navigation";
import Loading from "@/components/Loading";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { extractApiError } from "@/lib/apiResponse";

export default function Orders() {
    const { getToken } = useAuth();
    const { user, isLoaded } = useUser();
    const router = useRouter();

    const [orders, setOrders] = useState([]);
    const [page, setPage] = useState(1);
    const [pagination, setPagination] = useState({
        totalCount: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        hasNextPage: false,
        hasPrevPage: false,
    });
    const [loading, setLoading] = useState(true);

    const fetchOrders = useCallback(async (targetPage = 1) => {
        setLoading(true);
        try {
            const token = await getToken();
            const { data } = await axios.get(`/api/orders?page=${targetPage}&limit=10`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            const payload = data?.data || data;
            setOrders(payload.orders || []);
            if (payload.pagination) {
                setPagination(payload.pagination);
            }
        } catch (error) {
            toast.error(extractApiError(error, "Failed to load orders"));
        } finally {
            setLoading(false);
        }
    }, [getToken]);

    useEffect(() => {
        if (isLoaded) {
            if (user) {
                fetchOrders(page);
            } else {
                router.push('/');
            }
        }
    }, [isLoaded, user, page, fetchOrders, router]);

    const handleOrderCancelled = (updatedOrder) => {
        setOrders((prev) =>
            prev.map((order) =>
                order.id === updatedOrder.id
                    ? { ...order, ...updatedOrder }
                    : order
            )
        );
    };

    if (!isLoaded || loading) {
        return <Loading />;
    }

    return (
        <div className="min-h-[70vh] mx-6">
            {orders.length > 0 ? (
                <div className="my-20 max-w-7xl mx-auto">
                    <PageTitle
                        heading="My Orders"
                        text={`Showing total ${pagination.totalCount || orders.length} orders`}
                        linkText={'Go to home'}
                    />

                    <table className="w-full max-w-5xl text-slate-500 table-auto border-separate border-spacing-y-12 border-spacing-x-4">
                        <thead>
                            <tr className="max-sm:text-sm text-slate-600 max-md:hidden">
                                <th className="text-left">Product</th>
                                <th className="text-center">Total Price</th>
                                <th className="text-left">Address</th>
                                <th className="text-left">Status</th>
                            </tr>
                        </thead>
                        <tbody>
                            {orders.map((order) => (
                                <OrderItem
                                    order={order}
                                    key={order.id}
                                    onCancelled={handleOrderCancelled}
                                />
                            ))}
                        </tbody>
                    </table>

                    {pagination.totalPages > 1 && (
                        <div className="flex items-center justify-center gap-4 mt-6 mb-12 text-sm text-slate-600">
                            <button
                                disabled={!pagination.hasPrevPage}
                                onClick={() => setPage((p) => Math.max(1, p - 1))}
                                className="flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
                            >
                                <ChevronLeftIcon size={16} /> Prev
                            </button>
                            <span>
                                Page <strong>{pagination.page}</strong> of{' '}
                                <strong>{pagination.totalPages}</strong>
                            </span>
                            <button
                                disabled={!pagination.hasNextPage}
                                onClick={() => setPage((p) => p + 1)}
                                className="flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
                            >
                                Next <ChevronRightIcon size={16} />
                            </button>
                        </div>
                    )}
                </div>
            ) : (
                <div className="min-h-[80vh] mx-6 flex items-center justify-center text-slate-400">
                    <h1 className="text-2xl sm:text-4xl font-semibold">You have no orders</h1>
                </div>
            )}
        </div>
    );
}
