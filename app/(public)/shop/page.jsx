'use client'
import { Suspense, useEffect, useState } from "react"
import ProductCard from "@/components/ProductCard"
import { MoveLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { useRouter, useSearchParams } from "next/navigation"
import { PRODUCT_CATEGORIES } from "@/lib/categories"
import axios from "axios"

function ShopContent() {
    const searchParams = useSearchParams()
    const router = useRouter()

    const initialSearch = searchParams.get('search') || ''
    const initialCategory = searchParams.get('category') || ''
    const initialMinPrice = searchParams.get('minPrice') || ''
    const initialMaxPrice = searchParams.get('maxPrice') || ''
    const initialSort = searchParams.get('sort') || 'newest'
    const initialPage = Number(searchParams.get('page')) || 1

    const [searchInput, setSearchInput] = useState(initialSearch)
    const [category, setCategory] = useState(initialCategory)
    const [minPrice, setMinPrice] = useState(initialMinPrice)
    const [maxPrice, setMaxPrice] = useState(initialMaxPrice)
    const [sort, setSort] = useState(initialSort)
    const [page, setPage] = useState(initialPage)

    const [products, setProducts] = useState([])
    const [pagination, setPagination] = useState({
        totalCount: 0,
        page: 1,
        limit: 12,
        totalPages: 0,
        hasNextPage: false,
        hasPrevPage: false,
    })
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')

    useEffect(() => {
        setSearchInput(initialSearch)
        setCategory(initialCategory)
        setMinPrice(initialMinPrice)
        setMaxPrice(initialMaxPrice)
        setSort(initialSort)
        setPage(initialPage)
    }, [initialSearch, initialCategory, initialMinPrice, initialMaxPrice, initialSort, initialPage])

    useEffect(() => {
        let active = true
        const fetchCatalog = async () => {
            setLoading(true)
            setError('')
            try {
                const params = new URLSearchParams()
                if (initialSearch) params.set('search', initialSearch)
                if (initialCategory) params.set('category', initialCategory)
                if (initialMinPrice) params.set('minPrice', initialMinPrice)
                if (initialMaxPrice) params.set('maxPrice', initialMaxPrice)
                if (initialSort) params.set('sort', initialSort)
                params.set('page', String(initialPage))
                params.set('limit', '12')

                const { data } = await axios.get(`/api/products?${params.toString()}`)
                if (!active) return
                setProducts(data.products || [])
                if (data.pagination) {
                    setPagination(data.pagination)
                }
            } catch (err) {
                if (!active) return
                setError(err?.response?.data?.error || 'Failed to load products')
            } finally {
                if (active) setLoading(false)
            }
        }

        fetchCatalog()
        return () => {
            active = false
        }
    }, [initialSearch, initialCategory, initialMinPrice, initialMaxPrice, initialSort, initialPage])

    const updateQuery = (overrides = {}) => {
        const next = {
            search: searchInput.trim(),
            category,
            minPrice,
            maxPrice,
            sort,
            page: 1,
            ...overrides,
        }
        const params = new URLSearchParams()
        if (next.search) params.set('search', next.search)
        if (next.category) params.set('category', next.category)
        if (next.minPrice !== '' && next.minPrice !== null) params.set('minPrice', next.minPrice)
        if (next.maxPrice !== '' && next.maxPrice !== null) params.set('maxPrice', next.maxPrice)
        if (next.sort && next.sort !== 'newest') params.set('sort', next.sort)
        if (next.page && next.page > 1) params.set('page', String(next.page))

        const qs = params.toString()
        router.push(qs ? `/shop?${qs}` : '/shop')
    }

    const handleFilterSubmit = (e) => {
        e.preventDefault()
        updateQuery({ page: 1 })
    }

    const handleResetFilters = () => {
        setSearchInput('')
        setCategory('')
        setMinPrice('')
        setMaxPrice('')
        setSort('newest')
        setPage(1)
        router.push('/shop')
    }

    const hasActiveFilters = Boolean(
        initialSearch || initialCategory || initialMinPrice || initialMaxPrice || initialSort !== 'newest'
    )

    return (
        <div className="min-h-[70vh] mx-6">
            <div className="max-w-7xl mx-auto">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 my-6">
                    <h1
                        onClick={() => router.push('/shop')}
                        className="text-2xl text-slate-500 flex items-center gap-2 cursor-pointer"
                    >
                        {hasActiveFilters && <MoveLeftIcon size={20} />} All{' '}
                        <span className="text-slate-700 font-medium">Products</span>
                        <span className="text-sm text-slate-400 font-normal">
                            ({pagination.totalCount})
                        </span>
                    </h1>
                </div>

                {/* Search, Filter & Sort Controls */}
                <form
                    onSubmit={handleFilterSubmit}
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 mb-8 p-4 bg-slate-50 border border-slate-200 rounded-lg text-sm"
                >
                    <input
                        type="text"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search products..."
                        className="p-2 px-3 border border-slate-200 rounded bg-white outline-none lg:col-span-2"
                    />
                    <select
                        value={category}
                        onChange={(e) => {
                            const value = e.target.value
                            setCategory(value)
                            updateQuery({ category: value, page: 1 })
                        }}
                        className="p-2 px-3 border border-slate-200 rounded bg-white outline-none"
                    >
                        <option value="">All Categories</option>
                        {PRODUCT_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                                {cat}
                            </option>
                        ))}
                    </select>
                    <div className="flex gap-2">
                        <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={minPrice}
                            onChange={(e) => setMinPrice(e.target.value)}
                            placeholder="Min $"
                            className="p-2 px-3 border border-slate-200 rounded bg-white outline-none w-1/2"
                        />
                        <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={maxPrice}
                            onChange={(e) => setMaxPrice(e.target.value)}
                            placeholder="Max $"
                            className="p-2 px-3 border border-slate-200 rounded bg-white outline-none w-1/2"
                        />
                    </div>
                    <select
                        value={sort}
                        onChange={(e) => {
                            const value = e.target.value
                            setSort(value)
                            updateQuery({ sort: value, page: 1 })
                        }}
                        className="p-2 px-3 border border-slate-200 rounded bg-white outline-none"
                    >
                        <option value="newest">Newest</option>
                        <option value="price_asc">Price: Low to High</option>
                        <option value="price_desc">Price: High to Low</option>
                        <option value="rating">Top Rated</option>
                    </select>
                    <div className="flex gap-2">
                        <button
                            type="submit"
                            className="flex-1 bg-slate-800 text-white rounded px-3 py-2 hover:bg-slate-900 transition"
                        >
                            Apply
                        </button>
                        {hasActiveFilters && (
                            <button
                                type="button"
                                onClick={handleResetFilters}
                                className="border border-slate-300 text-slate-600 rounded px-3 py-2 hover:bg-white transition"
                            >
                                Clear
                            </button>
                        )}
                    </div>
                </form>

                {error && (
                    <div className="mb-6 p-3 rounded border border-red-200 bg-red-50 text-red-600 text-sm">
                        {error}
                    </div>
                )}

                {loading ? (
                    <div className="py-20 text-center text-slate-400">Loading products...</div>
                ) : products.length === 0 ? (
                    <div className="py-20 text-center text-slate-400">
                        No products found matching your filters.
                    </div>
                ) : (
                    <div className="grid grid-cols-2 sm:flex flex-wrap gap-6 xl:gap-12 mx-auto mb-12">
                        {products.map((product) => (
                            <ProductCard key={product.id} product={product} />
                        ))}
                    </div>
                )}

                {/* Pagination */}
                {pagination.totalPages > 1 && (
                    <div className="flex items-center justify-center gap-4 mb-24 text-sm text-slate-600">
                        <button
                            disabled={!pagination.hasPrevPage}
                            onClick={() => updateQuery({ page: page - 1 })}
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
                            onClick={() => updateQuery({ page: page + 1 })}
                            className="flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
                        >
                            Next <ChevronRightIcon size={16} />
                        </button>
                    </div>
                )}
            </div>
        </div>
    )
}

export default function Shop() {
    return (
        <Suspense fallback={<div className="py-20 text-center text-slate-400">Loading shop...</div>}>
            <ShopContent />
        </Suspense>
    )
}
