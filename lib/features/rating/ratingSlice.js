import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import axios from 'axios'

export const fetchUserRatings = createAsyncThunk('rating/fetchUserRatings', 
    async({getToken},thunkAPI)=>{
        try {
             const token = await getToken()
             const {data} = await axios.get('/api/rating',{headers :{Authorization :`Bearer ${token}`}})
             return data?.data?.ratings ?? data?.ratings ?? []
        } catch (error) {
            return thunkAPI.rejectWithValue(error?.response?.data)
        }
    }
)


const ratingSlice = createSlice({
    name: 'rating',
    initialState: {
        ratings: [],
    },
    reducers: {
        addRating: (state, action) => {
            if (!Array.isArray(state.ratings)) {
                state.ratings = []
            }
            if (action.payload) {
                state.ratings.push(action.payload)
            }
        },
    },
      extraReducers : (builder)=>(
            builder.addCase(fetchUserRatings.fulfilled , (state , action)=> {
                state.ratings = Array.isArray(action.payload) ? action.payload : []
            })
        )
})

export const { addRating } = ratingSlice.actions

export default ratingSlice.reducer