import { NextResponse } from "next/server";

export const ERROR_CODES = {
    VALIDATION_ERROR: "VALIDATION_ERROR",
    UNAUTHORIZED: "UNAUTHORIZED",
    FORBIDDEN: "FORBIDDEN",
    NOT_FOUND: "NOT_FOUND",
    CONFLICT: "CONFLICT",
    RATE_LIMITED: "RATE_LIMITED",
    INTERNAL_ERROR: "INTERNAL_ERROR",
};

/**
 * Standardized success response: { success: true, data }
 */
export function apiOk(data, status = 200) {
    return NextResponse.json({ success: true, data }, { status });
}

/**
 * Standardized error response: { success: false, error: { code, message } }
 * Never exposes stack traces or raw internal database errors.
 */
export function apiError(code, message, status = 400) {
    return NextResponse.json(
        {
            success: false,
            error: {
                code: code || ERROR_CODES.INTERNAL_ERROR,
                message: message || "An unexpected error occurred",
            },
        },
        { status }
    );
}

/**
 * Maps unexpected caught errors safely to HTTP responses without leaking internals.
 */
export function apiHandleError(error, fallbackMessage = "Internal server error") {
    console.error("API error:", error);

    if (error?.code === "P2002") {
        return apiError(ERROR_CODES.CONFLICT, "Resource already exists", 409);
    }
    if (error?.code === "P2003") {
        return apiError(
            ERROR_CODES.CONFLICT,
            "Operation blocked because the resource is referenced by existing records",
            409
        );
    }
    if (error?.code === "P2025") {
        return apiError(ERROR_CODES.NOT_FOUND, "Resource not found", 404);
    }

    return apiError(ERROR_CODES.INTERNAL_ERROR, fallbackMessage, 500);
}

/**
 * Extracts a human-readable error message from either standardized or legacy API payloads.
 */
export function extractApiError(axiosError, fallback = "Something went wrong") {
    const err = axiosError?.response?.data?.error;
    if (typeof err === "string") return err;
    if (err && typeof err.message === "string") return err.message;
    return axiosError?.response?.data?.message || axiosError?.message || fallback;
}
