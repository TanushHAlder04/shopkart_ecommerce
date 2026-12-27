'use client'
import Image from "next/image";
import { DotIcon } from "lucide-react";
import { useSelector } from "react-redux";
import Rating from "./Rating";
import { useState } from "react";
import RatingModal from "./RatingModal";
import { useAuth } from "@clerk/nextjs";
import axios from "axios";
import toast from "react-hot-toast";
import { extractApiError } from "@/lib/apiResponse";

const STATUS_STYLES = {
    ORDER_PLACED: "text-blue-600 bg-blue-100",
    PROCESSING: "text-amber-600 bg-amber-100",
    SHIPPED: "text-indigo-600 bg-indigo-100",
    DELIVERED: "text-green-600 bg-green-100",
    CANCELLED: "text-red-600 bg-red-100",
};

const OrderItem = ({ order, onCancelled }) => {
    const currency = process.env.NEXT_PUBLIC_CURRENCY_SYMBOL || '$';
    const [ratingModal, setRatingModal] = useState(null);
    const [cancelling, setCancelling] = useState(false);

    const { getToken } = useAuth();
    const { ratings } = useSelector(state => state.rating);
    const ratingList = Array.isArray(ratings) ? ratings : [];

    const canCancel = order.status === "ORDER_PLACED";
    const statusClass = STATUS_STYLES[order.status] || "text-slate-500 bg-slate-100";

    const handleCancelOrder = async () => {
        setCancelling(true);
        try {
            const token = await getToken();
            const { data } = await axios.post(
                '/api/orders/cancel',
                { orderId: order.id, reason: "Cancelled by customer" },
                { headers: { Authorization: `Bearer ${token}` } }
            );
            const updatedOrder = data?.data?.order || { ...order, status: "CANCELLED" };
            toast.success(data?.data?.message || "Order cancelled");
            onCancelled?.(updatedOrder);
        } catch (error) {
            toast.error(extractApiError(error, "Failed to cancel order"));
        } finally {
            setCancelling(false);
        }
    };

    return (
        <>
            <tr className="text-sm">
                <td className="text-left">
                    <div className="flex flex-col gap-6">
                        {order.orderItems.map((item, index) => (
                            <div key={index} className="flex items-center gap-4">
                                <div className="w-20 aspect-square bg-slate-100 flex items-center justify-center rounded-md">
                                    <Image
                                        className="h-14 w-auto"
                                        src={item.product.images[0]}
                                        alt="product_img"
                                        width={50}
                                        height={50}
                                    />
                                </div>
                                <div className="flex flex-col justify-center text-sm">
                                    <p className="font-medium text-slate-600 text-base">{item.product.name}</p>
                                    <p>{currency}{item.price} Qty : {item.quantity} </p>
                                    <p className="mb-1">{new Date(order.createdAt).toDateString()}</p>
                                    <div>
                                        {ratingList.find(rating => order.id === rating.orderId && item.product.id === rating.productId)
                                            ? <Rating value={ratingList.find(rating => order.id === rating.orderId && item.product.id === rating.productId).rating} />
                                            : <button onClick={() => setRatingModal({ orderId: order.id, productId: item.product.id })} className={`text-blue-600 hover:bg-blue-50 font-medium px-2 py-0.5 rounded transition ${order.status !== "DELIVERED" && 'hidden'}`}>Rate Product</button>
                                        }
                                    </div>
                                    {ratingModal && <RatingModal ratingModal={ratingModal} setRatingModal={setRatingModal} />}
                                </div>
                            </div>
                        ))}
                    </div>
                </td>

                <td className="text-center max-md:hidden">{currency}{order.total}</td>

                <td className="text-left max-md:hidden">
                    <p>{order.address.name}, {order.address.street},</p>
                    <p>{order.address.city}, {order.address.state}, {order.address.zip}, {order.address.country},</p>
                    <p>{order.address.phone}</p>
                </td>

                <td className="text-left space-y-2 text-sm max-md:hidden">
                    <div
                        className={`flex items-center justify-center gap-1 rounded-full p-1 px-2 capitalize ${statusClass}`}
                    >
                        <DotIcon size={10} className="scale-250" />
                        {order.status.split('_').join(' ').toLowerCase()}
                    </div>
                    {canCancel && (
                        <button
                            disabled={cancelling}
                            onClick={handleCancelOrder}
                            className="w-full text-xs text-red-600 border border-red-200 hover:bg-red-50 rounded py-1 transition disabled:opacity-50"
                        >
                            {cancelling ? "Cancelling..." : "Cancel Order"}
                        </button>
                    )}
                </td>
            </tr>
            {/* Mobile */}
            <tr className="md:hidden">
                <td colSpan={5}>
                    <p>{order.address.name}, {order.address.street}</p>
                    <p>{order.address.city}, {order.address.state}, {order.address.zip}, {order.address.country}</p>
                    <p>{order.address.phone}</p>
                    <br />
                    <div className="flex items-center gap-2">
                        <span className={`text-center px-6 py-1.5 rounded capitalize ${statusClass}`}>
                            {order.status.replace(/_/g, ' ').toLowerCase()}
                        </span>
                        {canCancel && (
                            <button
                                disabled={cancelling}
                                onClick={handleCancelOrder}
                                className="text-xs text-red-600 border border-red-200 hover:bg-red-50 rounded px-3 py-1.5 transition disabled:opacity-50"
                            >
                                {cancelling ? "Cancelling..." : "Cancel"}
                            </button>
                        )}
                    </div>
                </td>
            </tr>
            <tr>
                <td colSpan={4}>
                    <div className="border-b border-slate-300 w-6/7 mx-auto" />
                </td>
            </tr>
        </>
    );
};

export default OrderItem;
