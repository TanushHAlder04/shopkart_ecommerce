import StoreLayout from "@/components/store/StoreLayout";
import { prisma } from "@/lib/prisma";
import authSeller from "@/middlewares/authSeller";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";

export const metadata = {
    title: "ShopKart - Store Dashboard",
    description: "ShopKart - Store Dashboard",
};

export default async function RootStoreLayout({ children }) {
    const { userId, redirectToSignIn } = await auth();
    const isPlaywrightTest = process.env.PLAYWRIGHT_TEST === "true";

    if (!userId && !isPlaywrightTest) {
        return redirectToSignIn({ returnBackUrl: '/store' });
    }

    if (userId) {
        const storeId = await authSeller(userId);

        if (!storeId) {
            return (
                <div className="min-h-screen flex flex-col items-center justify-center text-center px-6">
                    <h1 className="text-2xl sm:text-4xl font-semibold text-slate-400">
                        You are not authorized to access this page
                    </h1>
                    <Link
                        href="/"
                        className="bg-slate-700 text-white flex items-center gap-2 mt-8 p-2 px-6 max-sm:text-sm rounded-full"
                    >
                        Go to home <ArrowRightIcon size={18} />
                    </Link>
                </div>
            );
        }

        const storeInfo = await prisma.store.findUnique({
            where: { id: storeId },
        });

        return (
            <StoreLayout initialStoreInfo={storeInfo}>
                {children}
            </StoreLayout>
        );
    }

    return (
        <StoreLayout>
            {children}
        </StoreLayout>
    );
}
