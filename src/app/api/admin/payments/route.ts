import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { getPaymentsForHotel } from "@/lib/db";
import { paymentTotals } from "@/lib/payments/ledger";

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const limit = parseInt(searchParams.get("limit") || "50");
  const offset = parseInt(searchParams.get("offset") || "0");

  try {
    const payments = await getPaymentsForHotel(session.hotelId);
    return NextResponse.json({
      payments: payments.filter((p) => !status || p.status === status).slice(offset, offset + limit),
      stats: paymentTotals(payments),
    });
  } catch (error) {
    console.error("Payments API error:", error);
    return NextResponse.json({ error: "Failed to fetch payments" }, { status: 500 });
  }
}
