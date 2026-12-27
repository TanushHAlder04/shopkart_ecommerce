'use client'
import { useUser ,UserButton } from "@clerk/nextjs"
import Link from "next/link"

const StoreNavbar = () => {

    const {user} = useUser()

    return (
        <div className="flex items-center justify-between px-6 sm:px-12 py-3 border-b border-slate-200 transition-all">
            <Link href="/" className="inline-flex items-start gap-2 text-3xl sm:text-4xl font-semibold text-slate-700">
                <span>
                    <span className="text-blue-600">Shop</span>Kart
                </span>
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full text-white bg-blue-600 mt-1 shrink-0">
                    Store
                </span>
            </Link>
            <div className="flex items-center gap-3">
                <p>Hi,{user?.firstName}</p>
                <UserButton/>

            </div>
        </div>
    )
}

export default StoreNavbar