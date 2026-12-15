'use client'
import { addAddress, updateAddress } from "@/lib/features/address/addressSlice"
import { useAuth } from "@clerk/nextjs"
import { XIcon } from "lucide-react"
import { useState } from "react"
import { toast } from "react-hot-toast"
import { useDispatch } from "react-redux"
import axios from "axios"

const AddressModal = ({ setShowAddressModal, editingAddress = null, onSaved }) => {

    const {getToken} = useAuth()
    const dispatch = useDispatch()
    const isEditing = Boolean(editingAddress?.id)

    const [address, setAddress] = useState({
        name: editingAddress?.name || '',
        email: editingAddress?.email || '',
        street: editingAddress?.street || '',
        city: editingAddress?.city || '',
        state: editingAddress?.state || '',
        zip: editingAddress?.zip || '',
        country: editingAddress?.country || '',
        phone: editingAddress?.phone || ''
    })

    const handleAddressChange = (e) => {
        setAddress({
            ...address,
            [e.target.name]: e.target.value
        })
    }

    const handleSubmit = async (e) => {
        e.preventDefault()
        try {
            const token = await getToken()
            const headers = { Authorization: `Bearer ${token}` }

            if (isEditing) {
                const { data } = await axios.patch(
                    '/api/address',
                    { id: editingAddress.id, address },
                    { headers }
                )
                dispatch(updateAddress(data.updatedAddress))
                onSaved?.(data.updatedAddress)
                toast.success(data.message)
            } else {
                const { data } = await axios.post('/api/address', { address }, { headers })
                dispatch(addAddress(data.newAddress))
                onSaved?.(data.newAddress)
                toast.success(data.message)
            }
            setShowAddressModal(false)

        } catch (error) {
            console.log(error)
            toast.error(error?.response?.data?.error || error?.response?.data?.message || error.message)
        }

    }

    return (
        <form onSubmit={e => toast.promise(handleSubmit(e), { loading: isEditing ? 'Updating Address...' : 'Adding Address...' })} className="fixed inset-0 z-50 bg-white/60 backdrop-blur h-screen flex items-center justify-center">
            <div className="flex flex-col gap-5 text-slate-700 w-full max-w-sm mx-6">
                <h2 className="text-3xl ">{isEditing ? 'Edit' : 'Add New'} <span className="font-semibold">Address</span></h2>
                <input name="name" onChange={handleAddressChange} value={address.name} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="text" placeholder="Enter your name" required />
                <input name="email" onChange={handleAddressChange} value={address.email} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="email" placeholder="Email address" required />
                <input name="street" onChange={handleAddressChange} value={address.street} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="text" placeholder="Street" required />
                <div className="flex gap-4">
                    <input name="city" onChange={handleAddressChange} value={address.city} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="text" placeholder="City" required />
                    <input name="state" onChange={handleAddressChange} value={address.state} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="text" placeholder="State" required />
                </div>
                <div className="flex gap-4">
                    <input name="zip" onChange={handleAddressChange} value={address.zip} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="number" placeholder="Zip code" required />
                    <input name="country" onChange={handleAddressChange} value={address.country} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="text" placeholder="Country" required />
                </div>
                <input name="phone" onChange={handleAddressChange} value={address.phone} className="p-2 px-4 outline-none border border-slate-200 rounded w-full" type="text" placeholder="Phone" required />
                <button className="bg-slate-800 text-white text-sm font-medium py-2.5 rounded-md hover:bg-slate-900 active:scale-95 transition-all">{isEditing ? 'UPDATE ADDRESS' : 'SAVE ADDRESS'}</button>
            </div>
            <XIcon size={30} className="absolute top-5 right-5 text-slate-500 hover:text-slate-700 cursor-pointer" onClick={() => setShowAddressModal(false)} />
        </form>
    )
}

export default AddressModal