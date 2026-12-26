'use client'
import { StarIcon } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import React from 'react'

const ProductCard = ({ product }) => {

    const currency = process.env.NEXT_PUBLIC_CURRENCY_SYMBOL || '$'

    // calculate the average rating of the product safely
    const ratings = Array.isArray(product.rating) ? product.rating : [];
    const rating = ratings.length > 0
        ? Math.round(ratings.reduce((acc, curr) => acc + curr.rating, 0) / ratings.length)
        : 0;

    const outOfStock = product.isPaused || !product.inStock || (typeof product.stockQuantity === 'number' && product.stockQuantity <= 0);
    const lowStock = !outOfStock && typeof product.stockQuantity === 'number' && product.stockQuantity <= 5;

    return (
        <Link href={`/product/${product.id}`} className=' group max-xl:mx-auto'>
            <div className='relative bg-[#F5F5F5] h-40  sm:w-60 sm:h-68 rounded-lg flex items-center justify-center'>
                <Image width={500} height={500} className='max-h-30 sm:max-h-40 w-auto group-hover:scale-115 transition duration-300' src={product.images[0]} alt={product.name || ''} />
                {outOfStock && (
                    <span className='absolute top-2 left-2 bg-slate-800/85 text-white text-[10px] px-2 py-0.5 rounded'>
                        Out of Stock
                    </span>
                )}
                {lowStock && (
                    <span className='absolute top-2 left-2 bg-amber-500 text-white text-[10px] px-2 py-0.5 rounded'>
                        Only {product.stockQuantity} left
                    </span>
                )}
            </div>
            <div className='flex justify-between gap-3 text-sm text-slate-800 pt-2 max-w-60'>
                <div>
                    <p>{product.name}</p>
                    <div className='flex'>
                        {Array(5).fill('').map((_, index) => (
                            <StarIcon key={index} size={14} className='text-transparent mt-0.5' fill={rating >= index + 1 ? "#00C950" : "#D1D5DB"} />
                        ))}
                    </div>
                </div>
                <p>{currency}{product.price}</p>
            </div>
        </Link>
    )
}

export default ProductCard