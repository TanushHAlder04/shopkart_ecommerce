'use client'

import { Star, XIcon } from 'lucide-react';
import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '@clerk/nextjs';
import { useDispatch } from 'react-redux';
import { addRating } from '@/lib/features/rating/ratingSlice';
import { addProductRating } from '@/lib/features/product/productSlice';
import { extractApiError } from '@/lib/apiResponse';
import axios from 'axios';

const RatingModal = ({ ratingModal, setRatingModal }) => {
    const { getToken } = useAuth();
    const dispatch = useDispatch();

    const [rating, setRating] = useState(0);
    const [review, setReview] = useState('');
    const [submitting, setSubmitting] = useState(false);

    const handleSubmit = async (e) => {
        if (e) e.preventDefault();
        if (submitting) return;

        if (rating < 1 || rating > 5) {
            toast.error('Please select a rating from 1 to 5 stars');
            return;
        }

        const trimmedReview = review.trim();
        if (trimmedReview.length > 2000) {
            toast.error('Review must be 2000 characters or fewer');
            return;
        }

        setSubmitting(true);
        try {
            const token = await getToken();
            const { data } = await axios.post(
                '/api/rating',
                {
                    productId: ratingModal.productId,
                    orderId: ratingModal.orderId,
                    rating,
                    review: trimmedReview,
                },
                { headers: { Authorization: `Bearer ${token}` } }
            );
            const payload = data?.data || data;
            if (payload?.rating) {
                dispatch(addRating(payload.rating));
                dispatch(addProductRating(payload.rating));
            }
            toast.success(payload?.message || 'Rating added successfully');
            setRating(0);
            setReview('');
            setRatingModal(null);
        } catch (error) {
            toast.error(extractApiError(error, 'Failed to submit rating'));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4'>
            <form onSubmit={handleSubmit} className='bg-white p-8 rounded-lg shadow-lg w-full max-w-sm relative'>
                <button
                    type='button'
                    onClick={() => setRatingModal(null)}
                    className='absolute top-3 right-3 text-gray-500 hover:text-gray-700'
                    aria-label='Close rating modal'
                >
                    <XIcon size={20} />
                </button>
                <h2 className='text-xl font-medium text-slate-600 mb-4'>Rate Product</h2>
                <div className='flex items-center justify-center gap-1 mb-4'>
                    {Array.from({ length: 5 }, (_, i) => (
                        <button
                            key={i}
                            type='button'
                            onClick={() => setRating(i + 1)}
                            aria-label={`Rate ${i + 1} star${i === 0 ? '' : 's'}`}
                            className='focus:outline-none'
                        >
                            <Star
                                className={`size-8 cursor-pointer ${rating > i ? 'text-green-400 fill-current' : 'text-gray-300'}`}
                            />
                        </button>
                    ))}
                </div>
                <textarea
                    className='w-full p-2 border border-gray-300 rounded-md mb-4 focus:outline-none focus:ring-2 focus:ring-blue-500'
                    placeholder='Write your review (optional)'
                    rows='4'
                    maxLength={2000}
                    value={review}
                    onChange={(e) => setReview(e.target.value)}
                />
                <button
                    type='submit'
                    disabled={submitting}
                    className='w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium py-2 rounded-md transition cursor-pointer'
                >
                    {submitting ? 'Submitting...' : 'Submit Rating'}
                </button>
            </form>
        </div>
    );
};

export default RatingModal;
