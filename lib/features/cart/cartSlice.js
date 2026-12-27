import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import axios from 'axios'

const GUEST_CART_KEY = 'shopkart_guest_cart'
let debounceTimer = null

function readGuestCart() {
    if (typeof window === 'undefined') return {}
    try {
        const raw = window.localStorage.getItem(GUEST_CART_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
        return {}
    }
}

function saveGuestCart(cartItems) {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.setItem(GUEST_CART_KEY, JSON.stringify(cartItems || {}))
    } catch {
        // Ignore storage errors
    }
}

function clearGuestCart() {
    if (typeof window === 'undefined') return
    try {
        window.localStorage.removeItem(GUEST_CART_KEY)
    } catch {
        // Ignore storage errors
    }
}

function calcTotal(cartItems) {
    return Object.values(cartItems || {}).reduce((acc, item) => acc + (Number(item) || 0), 0)
}

export const uploadCart = createAsyncThunk('cart/uploadCart',
    async ({ getToken }, thunkAPI) => {
        clearTimeout(debounceTimer)
        debounceTimer = setTimeout(async () => {
            try {
                const { cartItems } = thunkAPI.getState().cart;
                const token = await getToken();
                if (!token) return;
                await axios.post('/api/cart', { cart: cartItems }, {
                    headers: { Authorization: `Bearer ${token}` }
                });
            } catch (error) {
                console.warn('Cart sync failed:', error?.response?.data?.error?.message || error?.message);
            }
        }, 1000)
    }
)

export const fetchCart = createAsyncThunk('cart/fetchCart',
    async ({ getToken }, thunkAPI) => {
        try {
            const token = await getToken()
            const { data } = await axios.get('/api/cart', {
                headers: { Authorization: `Bearer ${token}` }
            })
            return data?.data ? data.data : data
        } catch (error) {
            return thunkAPI.rejectWithValue(error?.response?.data)
        }
    }
)

const cartSlice = createSlice({
    name: 'cart',
    initialState: {
        total: 0,
        cartItems: {},
        isCartLoaded: false,
    },
    reducers: {
        hydrateGuestCart: (state) => {
            const guestCart = readGuestCart()
            if (Object.keys(guestCart).length > 0) {
                state.cartItems = guestCart
                state.total = calcTotal(guestCart)
            }
        },
        addToCart: (state, action) => {
            const { productId } = action.payload
            if (state.cartItems[productId]) {
                state.cartItems[productId]++
            } else {
                state.cartItems[productId] = 1
            }
            state.total += 1
            if (!state.isCartLoaded) saveGuestCart(state.cartItems)
        },
        removeFromCart: (state, action) => {
            const { productId } = action.payload
            if (state.cartItems[productId]) {
                state.cartItems[productId]--
                if (state.cartItems[productId] === 0) {
                    delete state.cartItems[productId]
                }
                state.total = Math.max(0, state.total - 1)
                if (!state.isCartLoaded) saveGuestCart(state.cartItems)
            }
        },
        deleteItemFromCart: (state, action) => {
            const { productId } = action.payload
            state.total = Math.max(0, state.total - (state.cartItems[productId] || 0))
            delete state.cartItems[productId]
            if (!state.isCartLoaded) saveGuestCart(state.cartItems)
        },
        clearCart: (state) => {
            state.cartItems = {}
            state.total = 0
            clearGuestCart()
        },
    },
    extraReducers: (builder) => {
        builder.addCase(fetchCart.fulfilled, (state, action) => {
            const serverCart = action.payload?.cart || {}
            const guestCart = { ...readGuestCart(), ...state.cartItems }
            const hasGuestItems = !state.isCartLoaded && Object.keys(guestCart).length > 0

            let finalCart = { ...serverCart }
            if (hasGuestItems) {
                for (const [productId, qty] of Object.entries(guestCart)) {
                    const numericQty = Number(qty) || 0
                    if (numericQty > 0) {
                        finalCart[productId] = (Number(finalCart[productId]) || 0) + numericQty
                    }
                }
                clearGuestCart()
            }

            state.cartItems = finalCart
            state.total = calcTotal(finalCart)
            state.isCartLoaded = true
        })
    }
})

export const { hydrateGuestCart, addToCart, removeFromCart, clearCart, deleteItemFromCart } = cartSlice.actions

export default cartSlice.reducer
