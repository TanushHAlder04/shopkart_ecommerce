import AdminLayout from "@/components/admin/AdminLayout";
import authAdmin from "@/middlewares/authAdmin";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";

export const metadata = {
  title: "ShopKart - Admin",
  description: "ShopKart - Admin",
};

export default async function RootAdminLayout({ children }) {
  const { userId, sessionClaims, redirectToSignIn } = await auth();

  if (!userId) {
    return redirectToSignIn();
  }

  const isAdmin = await authAdmin(userId, sessionClaims);

  if (!isAdmin) {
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

  return <AdminLayout>{children}</AdminLayout>;
}