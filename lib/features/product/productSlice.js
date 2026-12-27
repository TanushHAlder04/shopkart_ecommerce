import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import axios from 'axios'


export const fetchProducts = createAsyncThunk('product/fetchProducts' ,
    async ({storeId},thunkAPI) => {
        try {
            const {data} = await axios.get('/api/products'+(storeId ?`?storeId=${storeId}` : ''))
            return data.products
        } catch (error) {
            return thunkAPI.rejectWithValue(error.response.data)
        }
        
    }
)


const productSlice = createSlice({
    name: 'product',
    initialState: {
        list: [],
    },
    reducers: {
        setProduct: (state, action) => {
            state.list = action.payload
        },
        clearProduct: (state) => {
            state.list = []
        },
        addProductRating: (state, action) => {
            const newRating = action.payload
            if (!newRating?.productId) return
            const product = state.list.find((p) => p.id === newRating.productId)
            if (product) {
                if (!Array.isArray(product.rating)) {
                    product.rating = []
                }
                product.rating.push(newRating)
            }
        }
    },
    extraReducers : (builder)=>(
        builder.addCase(fetchProducts.fulfilled , (state , action)=> {
            state.list = action.payload
        })
    )
})

export const { setProduct, clearProduct, addProductRating } = productSlice.actions

export default productSlice.reducer