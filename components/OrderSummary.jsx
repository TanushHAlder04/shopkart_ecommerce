import { PencilIcon, PlusIcon, SquarePenIcon, Trash2Icon, XIcon } from 'lucide-react';
import React, { useState } from 'react'
import AddressModal from './AddressModal';
import { useDispatch, useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { useRouter } from 'next/navigation';
import {useAuth, useUser} from '@clerk/nextjs'
import axios from 'axios';
import { fetchCart } from '@/lib/features/cart/cartSlice';
import { deleteAddress } from '@/lib/features/address/addressSlice';
import { extractApiError } from '@/lib/apiResponse';
import { placeOrderAction } from '@/app/actions/checkout';

const OrderSummary = ({ totalPrice, items }) => {

    const {user} = useUser()
    const {getToken} = useAuth()
    const dispatch = useDispatch()

    const currency = process.env.NEXT_PUBLIC_CURRENCY_SYMBOL || '$';

    const router = useRouter();

    const addressList = useSelector(state => state.address.list);

    const [paymentMethod, setPaymentMethod] = useState('COD');
    const [selectedAddress, setSelectedAddress] = useState(null);
    const [showAddressModal, setShowAddressModal] = useState(false);
    const [editingAddress, setEditingAddress] = useState(null);
    const [couponCodeInput, setCouponCodeInput] = useState('');
    const [coupon, setCoupon] = useState('');

    const handleDeleteAddress = async (addressId) => {
        try {
            const token = await getToken();
            const { data } = await axios.delete(`/api/address?id=${addressId}`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            dispatch(deleteAddress(addressId));
            if (selectedAddress?.id === addressId) {
                setSelectedAddress(null);
            }
            toast.success(data.message);
        } catch (error) {
            toast.error(error?.response?.data?.error || error.message);
        }
    }

    const handleCouponCode = async (event) => {
        event.preventDefault();
        try {
            if(!user){
                return toast('Please Login to Proceed')
            }
            const token = await getToken();
            const {data} = await axios.post('/api/coupon',{code: couponCodeInput},{headers :{Authorization :`Bearer ${token}`}})

            setCoupon(data?.data?.coupon || data.coupon)
            toast.success('Coupon Applied')

        } catch (error) {
            toast.error(extractApiError(error))
        }
        
    }

    const handlePlaceOrder = async (e) => {
        e.preventDefault();
        try {
            if(!user){
                return toast('Please Login to Place an Order')
            }
            if(!selectedAddress){
                return toast('Please select an Address')
            }
            const token = await getToken()
            
            const formData = new FormData();
            formData.append('addressId', selectedAddress.id);
            formData.append('items', JSON.stringify(items));
            formData.append('paymentMethod', paymentMethod);
            if (coupon) {
                formData.append('couponCode', coupon.code);
            }

            // Create order using Server Action
            const data = await placeOrderAction(formData);

            if (!data.success) {
                return toast.error(data.error);
            }

            if (paymentMethod === 'STRIPE') {
                window.location.href = data.url;
            } else {
                toast.success(data.message);
                router.push('/orders');
                dispatch(fetchCart({ getToken }));
            }

        } catch (error) {
           toast.error(error.message) 
        }    
    }

    return (
        <div className='w-full max-w-lg lg:max-w-[340px] bg-slate-50/30 border border-slate-200 text-slate-500 text-sm rounded-xl p-7'>
            <h2 className='text-xl font-medium text-slate-600'>Payment Summary</h2>
            <p className='text-slate-400 text-xs my-4'>Payment Method</p>
            <div className='flex gap-2 items-center'>
                <input type="radio" id="COD" onChange={() => setPaymentMethod('COD')} checked={paymentMethod === 'COD'} className='accent-gray-500' />
                <label htmlFor="COD" className='cursor-pointer'>COD</label>
            </div>
            <div className='flex gap-2 items-center mt-1'>
                <input type="radio" id="STRIPE" name='payment' onChange={() => setPaymentMethod('STRIPE')} checked={paymentMethod === 'STRIPE'} className='accent-gray-500' />
                <label htmlFor="STRIPE" className='cursor-pointer'>Stripe Payment</label>
            </div>
            <div className='my-4 py-4 border-y border-slate-200 text-slate-400'>
                <p>Address</p>
                {
                    selectedAddress ? (
                        <div className='flex gap-2 items-center justify-between'>
                            <p>{selectedAddress.name}, {selectedAddress.city}, {selectedAddress.state}, {selectedAddress.zip}</p>
                            <div className='flex items-center gap-2 shrink-0'>
                                <PencilIcon
                                    onClick={() => {
                                        setEditingAddress(selectedAddress);
                                        setShowAddressModal(true);
                                    }}
                                    title="Edit address"
                                    className='cursor-pointer hover:text-slate-700'
                                    size={16}
                                />
                                <Trash2Icon
                                    onClick={() => toast.promise(handleDeleteAddress(selectedAddress.id), { loading: 'Deleting Address...' })}
                                    title="Delete address"
                                    className='cursor-pointer hover:text-red-600'
                                    size={16}
                                />
                                <SquarePenIcon
                                    onClick={() => setSelectedAddress(null)}
                                    title="Change address"
                                    className='cursor-pointer hover:text-slate-700'
                                    size={18}
                                />
                            </div>
                        </div>
                    ) : (
                        <div>
                            {
                                addressList.length > 0 && (
                                    <select className='border border-slate-400 p-2 w-full my-3 outline-none rounded' onChange={(e) => setSelectedAddress(addressList[e.target.value])} >
                                        <option value="">Select Address</option>
                                        {
                                            addressList.map((address, index) => (
                                                <option key={address.id || index} value={index}>{address.name}, {address.city}, {address.state}, {address.zip}</option>
                                            ))
                                        }
                                    </select>
                                )
                            }
                            <button className='flex items-center gap-1 text-slate-600 mt-1' onClick={() => { setEditingAddress(null); setShowAddressModal(true); }} >Add Address <PlusIcon size={18} /></button>
                        </div>
                    )
                }
            </div>
            <div className='pb-4 border-b border-slate-200'>
                <div className='flex justify-between'>
                    <div className='flex flex-col gap-1 text-slate-400'>
                        <p>Subtotal:</p>
                        <p>Shipping:</p>
                        {coupon && <p>Coupon:</p>}
                    </div>
                    <div className='flex flex-col gap-1 font-medium text-right'>
                        <p>{currency}{totalPrice.toLocaleString()}</p>
                        <p>{user?.publicMetadata?.plan === 'plus' ? 'Free' : `${currency}5`}</p>
                        {coupon && <p>{`-${currency}${(coupon.discount / 100 * totalPrice).toFixed(2)}`}</p>}
                    </div>
                </div>
                {
                    !coupon ? (
                        <form onSubmit={e => toast.promise(handleCouponCode(e), { loading: 'Checking Coupon...' })} className='flex justify-center gap-3 mt-3'>
                            <input onChange={(e) => setCouponCodeInput(e.target.value)} value={couponCodeInput} type="text" placeholder='Coupon Code' className='border border-slate-400 p-1.5 rounded w-full outline-none' />
                            <button className='bg-slate-600 text-white px-3 rounded hover:bg-slate-800 active:scale-95 transition-all'>Apply</button>
                        </form>
                    ) : (
                        <div className='w-full flex items-center justify-center gap-2 text-xs mt-2'>
                            <p>Code: <span className='font-semibold ml-1'>{coupon.code.toUpperCase()}</span></p>
                            <p>{coupon.description}</p>
                            <XIcon size={18} onClick={() => setCoupon('')} className='hover:text-red-700 transition cursor-pointer' />
                        </div>
                    )
                }
            </div>
            <div className='flex justify-between py-4'>
                <p>Total:</p>
                <p className='font-medium text-right'>
                    {user?.publicMetadata?.plan === 'plus' ? 
                        `${currency}${coupon ? (totalPrice - (coupon.discount / 100 * totalPrice)).toFixed(2) : totalPrice.toLocaleString()}` :
                        `${currency}${coupon ? (totalPrice + 5 - (coupon.discount / 100 * totalPrice)).toFixed(2) : (totalPrice + 5).toLocaleString()}`
                    }
                    </p>
            </div>
            <button onClick={e => toast.promise(handlePlaceOrder(e), { loading: 'placing Order...' })} className='w-full bg-slate-700 text-white py-2.5 rounded hover:bg-slate-900 active:scale-95 transition-all'>Place Order</button>

            {showAddressModal && (
                <AddressModal
                    setShowAddressModal={(open) => {
                        setShowAddressModal(open);
                        if (!open) setEditingAddress(null);
                    }}
                    editingAddress={editingAddress}
                    onSaved={(saved) => setSelectedAddress(saved)}
                />
            )}

        </div>
    )
}

export default OrderSummary