// Starts a session for a login that just proved who they are (password, or a setup link).

import { NextResponse } from "next/server";
import { getHotelById } from "@/lib/db";
import { createSessionToken, getSessionCookieOptions } from "@/lib/admin/auth";
import { billingView, sessionBillingClaim, type HotelBilling } from "@/lib/billing/access";

export async function sessionResponse(user: {
  id: string;
  hotel_id: string;
  email: string | null;
  username?: string | null;
  role: string;
}): Promise<NextResponse> {
  const hotel = await getHotelById(user.hotel_id);
  if (!hotel) {
    return NextResponse.json({ error: "Hotel not found" }, { status: 500 });
  }

  // L2: a hotel that signed up but has no card (or whose plan ended) gets a session that only
  // opens the sign-up steps. Hotels without billing columns or status (Aracuya) are never blocked.
  const view = billingView(hotel as HotelBilling);
  const blocked = sessionBillingClaim(view);
  const token = await createSessionToken({
    userId: user.id,
    hotelId: user.hotel_id,
    email: user.email ?? "",
    ...(user.username ? { username: user.username } : {}),
    hotelName: hotel.name,
    role: user.role,
    ...(blocked ? { billing: blocked } : {}),
  });

  const { name, options } = getSessionCookieOptions();
  const response = NextResponse.json({ success: true, ...(blocked ? { next: "/signup" } : {}) });
  response.cookies.set(name, token, options);
  return response;
}
