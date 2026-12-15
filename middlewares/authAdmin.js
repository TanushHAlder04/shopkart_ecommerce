import { auth } from "@clerk/nextjs/server";

/**
 * Verifies whether the current authenticated user has the `admin` role
 * via Clerk's `publicMetadata` exposed on `sessionClaims` (zero extra API calls).
 */
const authAdmin = async (userId, sessionClaims) => {
    try {
        if (userId === null || userId === "") return false;

        let resolvedUserId = userId;
        let resolvedClaims = sessionClaims;

        if (!resolvedUserId || !resolvedClaims) {
            const session = await auth();
            resolvedUserId = resolvedUserId ?? session.userId;
            resolvedClaims = resolvedClaims ?? session.sessionClaims;
        }

        if (!resolvedUserId) return false;

        const role =
            resolvedClaims?.metadata?.role ??
            resolvedClaims?.publicMetadata?.role ??
            resolvedClaims?.public_metadata?.role;

        return role === "admin";
    } catch (error) {
        console.error(error);
        return false;
    }
};

export default authAdmin;