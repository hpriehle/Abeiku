// PATCH /api/admin/guest-info: what the WhatsApp bot may tell a booked guest (Settings > Guest info).
// Empty clears a field; the bot then asks a person.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { isMissingSchema } from "@/lib/db/hotel-feeds";
import { supabase } from "@/lib/supabase/client";
import { parseGuestInfo } from "@/lib/guest-requests/guest-info";

export async function PATCH(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = parseGuestInfo(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const { meals, ...fields } = parsed.info;
  const { error } = await supabase
    .from("hotels")
    // shortcut: one flat list of meals, stored as one menu category; add categories when a hotel asks for them
    .update({ ...fields, room_service_menu: meals.length ? [{ category: "Meals", items: meals }] : [], updated_at: new Date().toISOString() })
    .eq("id", session.hotelId);
  if (!error) return NextResponse.json({ success: true });
  if (isMissingSchema(error)) {
    return NextResponse.json({ error: "Guest info can't be saved yet. Please try again later." }, { status: 409 });
  }
  console.error("[guest-info] save:", error.message);
  return NextResponse.json({ error: "Something went wrong on our side. Please try again in a moment." }, { status: 500 });
}
