'use client'
import { useEffect, useState } from "react"
import { toast } from "react-hot-toast"
import Image from "next/image"
import Loading from "@/components/Loading"
import { PencilIcon, Trash2Icon, XIcon } from "lucide-react"
import { PRODUCT_CATEGORIES } from "@/lib/categories"

import { useAuth, useUser } from "@clerk/nextjs"
import axios from "axios"

export default function StoreManageProducts() {
    const { getToken } = useAuth()
    const { user } = useUser()

    const currency = process.env.NEXT_PUBLIC_CURRENCY_SYMBOL || '$'

    const [loading, setLoading] = useState(true)
    const [products, setProducts] = useState([])
    const [editingProduct, setEditingProduct] = useState(null)
    const [editForm, setEditForm] = useState({
        name: "",
        description: "",
        mrp: 0,
        price: 0,
        category: "",
        stockQuantity: 0,
    })

    const fetchProducts = async () => {
        try {
            const token = await getToken()
            const { data } = await axios.get('/api/store/product', {
                headers: { Authorization: `Bearer ${token}` },
            })
            setProducts(
                data.products.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
            )
        } catch (error) {
            toast.error(error?.response?.data?.error || error.message)
        }
        setLoading(false)
    }

    const toggleStock = async (productId) => {
        try {
            const token = await getToken()
            const { data } = await axios.post(
                '/api/store/stock-toggle',
                { productId },
                { headers: { Authorization: `Bearer ${token}` } }
            )
            setProducts((prev) =>
                prev.map((product) =>
                    product.id === productId
                        ? data.product || { ...product, isPaused: !product.isPaused }
                        : product
                )
            )
            toast.success(data.message)
        } catch (error) {
            toast.error(error?.response?.data?.error || error.message)
        }
    }

    const openEditModal = (product) => {
        setEditingProduct(product)
        setEditForm({
            name: product.name,
            description: product.description,
            mrp: product.mrp,
            price: product.price,
            category: product.category,
            stockQuantity: product.stockQuantity ?? 0,
        })
    }

    const handleUpdateProduct = async (e) => {
        e.preventDefault()
        if (!editingProduct) return

        try {
            const token = await getToken()
            const { data } = await axios.patch(
                '/api/store/product',
                {
                    productId: editingProduct.id,
                    ...editForm,
                    mrp: Number(editForm.mrp),
                    price: Number(editForm.price),
                    stockQuantity: Number(editForm.stockQuantity),
                },
                { headers: { Authorization: `Bearer ${token}` } }
            )

            setProducts((prev) =>
                prev.map((p) => (p.id === editingProduct.id ? data.product : p))
            )
            toast.success(data.message)
            setEditingProduct(null)
        } catch (error) {
            toast.error(error?.response?.data?.error || error.message)
        }
    }

    const handleDeleteProduct = async (productId) => {
        try {
            const token = await getToken()
            const { data } = await axios.delete(`/api/store/product?productId=${productId}`, {
                headers: { Authorization: `Bearer ${token}` },
            })
            setProducts((prev) => prev.filter((p) => p.id !== productId))
            toast.success(data.message)
        } catch (error) {
            toast.error(error?.response?.data?.error || error.message)
        }
    }

    useEffect(() => {
        if (user) {
            fetchProducts()
        }
    }, [user])

    if (loading) return <Loading />

    return (
        <>
            <h1 className="text-2xl text-slate-500 mb-5">
                Manage <span className="text-slate-800 font-medium">Products</span>
            </h1>
            <table className="w-full max-w-5xl text-left ring ring-slate-200 rounded overflow-hidden text-sm">
                <thead className="bg-slate-50 text-gray-700 uppercase tracking-wider">
                    <tr>
                        <th className="px-4 py-3">Name</th>
                        <th className="px-4 py-3 hidden md:table-cell">Category</th>
                        <th className="px-4 py-3 hidden md:table-cell">MRP</th>
                        <th className="px-4 py-3">Price</th>
                        <th className="px-4 py-3">Stock</th>
                        <th className="px-4 py-3">Available</th>
                        <th className="px-4 py-3 text-center">Actions</th>
                    </tr>
                </thead>
                <tbody className="text-slate-700">
                    {products.map((product) => (
                        <tr key={product.id} className="border-t border-gray-200 hover:bg-gray-50">
                            <td className="px-4 py-3">
                                <div className="flex gap-2 items-center">
                                    <Image
                                        width={40}
                                        height={40}
                                        className="p-1 shadow rounded cursor-pointer object-cover"
                                        src={product.images[0]}
                                        alt={product.name}
                                    />
                                    <span className="truncate max-w-44">{product.name}</span>
                                </div>
                            </td>
                            <td className="px-4 py-3 text-slate-500 hidden md:table-cell">
                                {product.category}
                            </td>
                            <td className="px-4 py-3 hidden md:table-cell">
                                {currency} {product.mrp.toLocaleString()}
                            </td>
                            <td className="px-4 py-3">
                                {currency} {product.price.toLocaleString()}
                            </td>
                            <td className="px-4 py-3 font-medium">
                                <span
                                    className={
                                        (product.stockQuantity ?? 0) === 0
                                            ? "text-red-500"
                                            : "text-slate-700"
                                    }
                                >
                                    {product.stockQuantity ?? 0}
                                </span>
                            </td>
                            <td className="px-4 py-3">
                                <label className="relative inline-flex items-center cursor-pointer text-gray-900 gap-3">
                                    <input
                                        type="checkbox"
                                        className="sr-only peer"
                                        onChange={() =>
                                            toast.promise(toggleStock(product.id), {
                                                loading: "Updating availability...",
                                            })
                                        }
                                        checked={!product.isPaused}
                                    />
                                    <div className="w-9 h-5 bg-slate-300 rounded-full peer peer-checked:bg-green-600 transition-colors duration-200"></div>
                                    <span className="dot absolute left-1 top-1 w-3 h-3 bg-white rounded-full transition-transform duration-200 ease-in-out peer-checked:translate-x-4"></span>
                                    <span className="text-xs text-slate-500 ml-1">
                                        {product.isPaused ? "Paused" : product.inStock ? "Live" : "No stock"}
                                    </span>
                                </label>
                            </td>
                            <td className="px-4 py-3">
                                <div className="flex items-center justify-center gap-3">
                                    <button
                                        onClick={() => openEditModal(product)}
                                        title="Edit product"
                                        className="text-slate-500 hover:text-slate-800"
                                    >
                                        <PencilIcon size={16} />
                                    </button>
                                    <button
                                        onClick={() =>
                                            toast.promise(handleDeleteProduct(product.id), {
                                                loading: "Deleting product...",
                                            })
                                        }
                                        title="Delete product"
                                        className="text-slate-500 hover:text-red-600"
                                    >
                                        <Trash2Icon size={16} />
                                    </button>
                                </div>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>

            {editingProduct && (
                <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
                    <form
                        onSubmit={(e) =>
                            toast.promise(handleUpdateProduct(e), {
                                loading: "Updating product...",
                            })
                        }
                        className="bg-white rounded-lg shadow-xl w-full max-w-md p-6 flex flex-col gap-4 text-slate-700"
                    >
                        <div className="flex items-center justify-between">
                            <h2 className="text-xl font-semibold">Edit Product</h2>
                            <button
                                type="button"
                                onClick={() => setEditingProduct(null)}
                                className="text-slate-400 hover:text-slate-700"
                            >
                                <XIcon size={20} />
                            </button>
                        </div>

                        <label className="flex flex-col gap-1 text-sm">
                            Name
                            <input
                                type="text"
                                value={editForm.name}
                                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                                className="p-2 px-3 border border-slate-200 rounded outline-none"
                                required
                            />
                        </label>

                        <label className="flex flex-col gap-1 text-sm">
                            Description
                            <textarea
                                rows={3}
                                value={editForm.description}
                                onChange={(e) =>
                                    setEditForm({ ...editForm, description: e.target.value })
                                }
                                className="p-2 px-3 border border-slate-200 rounded outline-none resize-none"
                                required
                            />
                        </label>

                        <div className="grid grid-cols-3 gap-3 text-sm">
                            <label className="flex flex-col gap-1">
                                MRP ($)
                                <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    value={editForm.mrp}
                                    onChange={(e) =>
                                        setEditForm({ ...editForm, mrp: e.target.value })
                                    }
                                    className="p-2 px-3 border border-slate-200 rounded outline-none"
                                    required
                                />
                            </label>
                            <label className="flex flex-col gap-1">
                                Price ($)
                                <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    value={editForm.price}
                                    onChange={(e) =>
                                        setEditForm({ ...editForm, price: e.target.value })
                                    }
                                    className="p-2 px-3 border border-slate-200 rounded outline-none"
                                    required
                                />
                            </label>
                            <label className="flex flex-col gap-1">
                                Stock
                                <input
                                    type="number"
                                    step="1"
                                    min="0"
                                    value={editForm.stockQuantity}
                                    onChange={(e) =>
                                        setEditForm({
                                            ...editForm,
                                            stockQuantity: e.target.value,
                                        })
                                    }
                                    className="p-2 px-3 border border-slate-200 rounded outline-none"
                                    required
                                />
                            </label>
                        </div>

                        <label className="flex flex-col gap-1 text-sm">
                            Category
                            <select
                                value={editForm.category}
                                onChange={(e) =>
                                    setEditForm({ ...editForm, category: e.target.value })
                                }
                                className="p-2 px-3 border border-slate-200 rounded outline-none"
                                required
                            >
                                {PRODUCT_CATEGORIES.map((cat) => (
                                    <option key={cat} value={cat}>
                                        {cat}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <div className="flex justify-end gap-2 mt-2">
                            <button
                                type="button"
                                onClick={() => setEditingProduct(null)}
                                className="px-4 py-2 text-sm border border-slate-300 rounded hover:bg-slate-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="px-4 py-2 text-sm bg-slate-800 text-white rounded hover:bg-slate-900"
                            >
                                Save Changes
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </>
    )
}
