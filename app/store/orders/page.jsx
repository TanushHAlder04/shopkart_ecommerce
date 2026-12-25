'use client'
import { useCallback, useEffect, useState } from "react"
import Loading from "@/components/Loading"
import { useAuth } from "@clerk/nextjs"
import axios from "axios"
import toast from "react-hot-toast"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { extractApiError } from "@/lib/apiResponse"

const ALLOWED_NEXT_STATUSES = {
    ORDER_PLACED: ["PROCESSING", "CANCELLED"],
    PROCESSING: ["SHIPPED", "CANCELLED"],
    SHIPPED: ["DELIVERED"],
    DELIVERED: [],
    CANCELLED: [],
}

export default function StoreOrders() {
    const [orders, setOrders] = useState([])
    const [page, setPage] = useState(1)
    const [pagination, setPagination] = useState({
        totalCount: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        hasNextPage: false,
        hasPrevPage: false,
    })
    const [loading, setLoading] = useState(true)
    const [selectedOrder, setSelectedOrder] = useState(null)
    const [isModalOpen, setIsModalOpen] = useState(false)

    const { getToken } = useAuth()

    const fetchOrders = useCallback(async (targetPage = 1) => {
        setLoading(true)
        try {
            const token = await getToken()
            const { data } = await axios.get(`/api/store/orders?page=${targetPage}&limit=10`, {
                headers: { Authorization: `Bearer ${token}` },
            })
            const payload = data?.data || data
            setOrders(payload.orders || [])
            if (payload.pagination) {
                setPagination(payload.pagination)
            }
        } catch (error) {
            toast.error(extractApiError(error, "Failed to fetch store orders"))
        } finally {
            setLoading(false)
        }
    }, [getToken])

    const updateOrderStatus = async (orderId, status) => {
        try {
            const token = await getToken()
            const { data } = await axios.post(
                '/api/store/orders',
                { orderId, status },
                { headers: { Authorization: `Bearer ${token}` } }
            )
            const updatedOrder = data?.data?.order
            setOrders((prev) =>
                prev.map((order) =>
                    order.id === orderId
                        ? { ...order, ...(updatedOrder || {}), status }
                        : order
                )
            )
            toast.success(data?.data?.message || 'Order status updated!')
        } catch (error) {
            toast.error(extractApiError(error, "Failed to update order status"))
        }
    }

    const openModal = (order) => {
        setSelectedOrder(order)
        setIsModalOpen(true)
    }

    const closeModal = () => {
        setSelectedOrder(null)
        setIsModalOpen(false)
    }

    useEffect(() => {
        fetchOrders(page)
    }, [page, fetchOrders])

    if (loading) return <Loading />

    return (
        <>
            <h1 className="text-2xl text-slate-500 mb-5">
                Store <span className="text-slate-800 font-medium">Orders</span>
            </h1>
            {orders.length === 0 ? (
                <p>No orders found</p>
            ) : (
                <>
                    <div className="overflow-x-auto max-w-5xl rounded-md shadow border border-gray-200">
                        <table className="w-full text-sm text-left text-gray-600">
                            <thead className="bg-gray-50 text-gray-700 text-xs uppercase tracking-wider">
                                <tr>
                                    {["Sr. No.", "Customer", "Total", "Payment", "Coupon", "Status", "Date"].map((heading, i) => (
                                        <th key={i} className="px-4 py-3">{heading}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {orders.map((order, index) => {
                                    const nextStatuses = ALLOWED_NEXT_STATUSES[order.status] || []
                                    const isTerminal = nextStatuses.length === 0
                                    return (
                                        <tr
                                            key={order.id}
                                            className="hover:bg-gray-50 transition-colors duration-150 cursor-pointer"
                                            onClick={() => openModal(order)}
                                        >
                                            <td className="pl-6 text-green-600">
                                                {(pagination.page - 1) * pagination.limit + index + 1}
                                            </td>
                                            <td className="px-4 py-3">{order.user?.name}</td>
                                            <td className="px-4 py-3 font-medium text-slate-800">${order.total}</td>
                                            <td className="px-4 py-3">{order.paymentMethod}</td>
                                            <td className="px-4 py-3">
                                                {order.isCouponUsed ? (
                                                    <span className="bg-green-100 text-green-700 text-xs px-2 py-1 rounded-full">
                                                        {order.coupon?.code}
                                                    </span>
                                                ) : (
                                                    "—"
                                                )}
                                            </td>
                                            <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                                                <select
                                                    value={order.status}
                                                    disabled={isTerminal}
                                                    onChange={(e) => updateOrderStatus(order.id, e.target.value)}
                                                    className="border border-gray-300 rounded-md text-sm p-1 disabled:opacity-60 disabled:bg-gray-100"
                                                >
                                                    <option value={order.status}>{order.status}</option>
                                                    {nextStatuses.map((status) => (
                                                        <option key={status} value={status}>
                                                            {status}
                                                        </option>
                                                    ))}
                                                </select>
                                            </td>
                                            <td className="px-4 py-3 text-gray-500">
                                                {new Date(order.createdAt).toLocaleString()}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>

                    {pagination.totalPages > 1 && (
                        <div className="flex items-center gap-4 mt-6 text-sm text-slate-600">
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
                </>
            )}

            {/* Modal */}
            {isModalOpen && selectedOrder && (
                <div onClick={closeModal} className="fixed inset-0 flex items-center justify-center bg-black/50 text-slate-700 text-sm backdrop-blur-xs z-50">
                    <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-lg shadow-lg max-w-2xl w-full p-6 relative">
                        <h2 className="text-xl font-semibold text-slate-900 mb-4 text-center">
                            Order Details
                        </h2>

                        {/* Customer Details */}
                        <div className="mb-4">
                            <h3 className="font-semibold mb-2">Customer Details</h3>
                            <p><span className="text-green-700">Name:</span> {selectedOrder.user?.name}</p>
                            <p><span className="text-green-700">Email:</span> {selectedOrder.user?.email}</p>
                            <p><span className="text-green-700">Phone:</span> {selectedOrder.address?.phone}</p>
                            <p><span className="text-green-700">Address:</span> {`${selectedOrder.address?.street}, ${selectedOrder.address?.city}, ${selectedOrder.address?.state}, ${selectedOrder.address?.zip}, ${selectedOrder.address?.country}`}</p>
                        </div>

                        {/* Products */}
                        <div className="mb-4">
                            <h3 className="font-semibold mb-2">Products</h3>
                            <div className="space-y-2">
                                {selectedOrder.orderItems.map((item, i) => (
                                    <div key={i} className="flex items-center gap-4 border border-slate-100 shadow rounded p-2">
                                        <img
                                            src={item.product.images?.[0].src || item.product.images?.[0]}
                                            alt={item.product?.name}
                                            className="w-16 h-16 object-cover rounded"
                                        />
                                        <div className="flex-1">
                                            <p className="text-slate-800">{item.product?.name}</p>
                                            <p>Qty: {item.quantity}</p>
                                            <p>Price: ${item.price}</p>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Payment & Status */}
                        <div className="mb-4 space-y-1">
                            <p><span className="text-green-700">Payment Method:</span> {selectedOrder.paymentMethod}</p>
                            <p><span className="text-green-700">Paid:</span> {selectedOrder.isPaid ? "Yes" : "No"}</p>
                            {selectedOrder.subtotal > 0 && (
                                <p>
                                    <span className="text-green-700">Breakdown:</span>{' '}
                                    Subtotal ${selectedOrder.subtotal} | Discount -${selectedOrder.discountAmount || 0} | Shipping ${selectedOrder.shippingFee || 0} | Tax ${selectedOrder.taxAmount || 0}
                                </p>
                            )}
                            {selectedOrder.isCouponUsed && (
                                <p><span className="text-green-700">Coupon:</span> {selectedOrder.coupon.code} ({selectedOrder.coupon.discount}% off)</p>
                            )}
                            <p><span className="text-green-700">Status:</span> {selectedOrder.status}</p>
                            {selectedOrder.cancellationReason && (
                                <p><span className="text-red-600">Cancellation Reason:</span> {selectedOrder.cancellationReason}</p>
                            )}
                            {selectedOrder.refundStatus && (
                                <p><span className="text-amber-700">Refund Status:</span> {selectedOrder.refundStatus}</p>
                            )}
                            <p><span className="text-green-700">Order Date:</span> {new Date(selectedOrder.createdAt).toLocaleString()}</p>
                        </div>

                        <div className="flex justify-end">
                            <button onClick={closeModal} className="px-4 py-2 bg-slate-200 rounded hover:bg-slate-300">
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    )
}
