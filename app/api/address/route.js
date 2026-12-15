import { prisma } from "@/lib/prisma";
import { auth } from '@clerk/nextjs/server';
import { NextResponse } from "next/server";

const ALLOWED_ADDRESS_FIELDS = [
    "name",
    "email",
    "street",
    "city",
    "state",
    "zip",
    "country",
    "phone",
];

/**
 * Extracts only whitelisted address fields and trims string values.
 * When `partial` is false, ensures all required fields are present and non-empty.
 */
function sanitizeAddressInput(rawAddress, { partial = false } = {}) {
    if (!rawAddress || typeof rawAddress !== "object" || Array.isArray(rawAddress)) {
        return { error: "Invalid address payload" };
    }

    const sanitized = {};
    for (const field of ALLOWED_ADDRESS_FIELDS) {
        if (rawAddress[field] !== undefined && rawAddress[field] !== null) {
            const value = String(rawAddress[field]).trim();
            if (value) {
                sanitized[field] = value;
            }
        }
    }

    if (!partial) {
        const missing = ALLOWED_ADDRESS_FIELDS.filter((field) => !sanitized[field]);
        if (missing.length > 0) {
            return { error: `Missing required address fields: ${missing.join(", ")}` };
        }
    } else if (Object.keys(sanitized).length === 0) {
        return { error: "No valid address fields provided" };
    }

    return { data: sanitized };
}

// Add new Address
export async function POST(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { address } = await request.json();
        const { data, error } = sanitizeAddressInput(address);
        if (error) {
            return NextResponse.json({ error }, { status: 400 });
        }

        const newAddress = await prisma.address.create({
            data: {
                ...data,
                userId,
            },
        });

        return NextResponse.json({ newAddress, message: "Address added successfully" });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}

// Get all addresses for a user
export async function GET(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const addresses = await prisma.address.findMany({
            where: { userId },
        });

        return NextResponse.json({ addresses });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}

// Update an existing Address owned by the user
export async function PATCH(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { id, address } = await request.json();
        if (!id) {
            return NextResponse.json({ error: "Address id is required" }, { status: 400 });
        }

        const existing = await prisma.address.findFirst({
            where: { id, userId },
        });
        if (!existing) {
            return NextResponse.json({ error: "Address not found" }, { status: 404 });
        }

        const { data, error } = sanitizeAddressInput(address, { partial: true });
        if (error) {
            return NextResponse.json({ error }, { status: 400 });
        }

        const updatedAddress = await prisma.address.update({
            where: { id },
            data,
        });

        return NextResponse.json({ updatedAddress, message: "Address updated successfully" });
    } catch (error) {
        console.error(error);
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}

// Delete an Address owned by the user
export async function DELETE(request) {
    try {
        const { userId } = await auth();
        if (!userId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { searchParams } = new URL(request.url);
        let id = searchParams.get("id");
        if (!id) {
            const body = await request.json().catch(() => ({}));
            id = body?.id;
        }

        if (!id) {
            return NextResponse.json({ error: "Address id is required" }, { status: 400 });
        }

        const existing = await prisma.address.findFirst({
            where: { id, userId },
        });
        if (!existing) {
            return NextResponse.json({ error: "Address not found" }, { status: 404 });
        }

        await prisma.address.delete({
            where: { id },
        });

        return NextResponse.json({ id, message: "Address deleted successfully" });
    } catch (error) {
        console.error(error);
        if (error.code === "P2003") {
            return NextResponse.json(
                { error: "Cannot delete an address associated with existing orders" },
                { status: 409 }
            );
        }
        return NextResponse.json({ error: error.code || error.message }, { status: 400 });
    }
}
