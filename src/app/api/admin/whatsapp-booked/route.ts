// "Mark as booked" for a WhatsApp thread (docs/whatsapp-booked-contract.md).
// GET  ?conversationId=  → what the thread shows: the site message, the last booking, whether it is switched on.
// POST {conversationId, check_in, check_out, room, guests, amount, currency} → one POST to aracuya.com.
// Any signed-in user of the hotel (owner, staff, manager); the thread must belong to the session's hotel.

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin/auth";
import { getHotelById } from "@/lib/db";
import { supabase } from "@/lib/supabase/client";
import { SYNC_HOTEL_SLUG } from "@/lib/bookings/feeds";
import { logEvent } from "@/lib/whatsapp/chat-logger";
import { bookedConfig, buildBooked, sendBooked } from "@/lib/whatsapp/booked";
import { parseSiteMessage, type SiteMessage } from "@/lib/whatsapp/site-ref";

const EVENT = "wa_booked";

/** The thread, only if it is this hotel's and the hotel is the one aracuya.com belongs to. */
async function loadThread(hotelId: string, conversationId: string) {
  const hotel = await getHotelById(hotelId);
  // The endpoint is Aracuya's: no other hotel's guests are ever sent there.
  if (hotel?.slug !== SYNC_HOTEL_SLUG) return null;
  const { data: conv, error } = await supabase
    .from("conversations")
    .select("id, phone, guest_name")
    .eq("id", conversationId)
    .eq("hotel_id", hotelId)
    .maybeSingle();
  if (error) throw error;
  if (!conv) return null;

  const { data: inbound, error: msgError } = await supabase
    .from("chat_messages")
    .select("body")
    .eq("hotel_id", hotelId)
    .eq("conversation_id", conversationId)
    .eq("direction", "inbound")
    .ilike("body", "Hello%like to book%")
    .order("created_at", { ascending: false })
    .limit(5);
  if (msgError) throw msgError;
  let site: SiteMessage | null = null;
  for (const m of inbound ?? []) if ((site = parseSiteMessage(m.body))) break;

  return { conv: conv as { id: string; phone: string; guest_name: string | null }, site };
}

export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const conversationId = request.nextUrl.searchParams.get("conversationId") ?? "";

  try {
    const thread = await loadThread(session.hotelId, conversationId);
    if (!thread) return NextResponse.json({ available: false });
    const { data: last } = await supabase
      .from("conversation_events")
      .select("metadata")
      .eq("hotel_id", session.hotelId)
      .eq("conversation_id", conversationId)
      .eq("event_type", EVENT)
      .order("created_at", { ascending: false })
      .limit(1);
    return NextResponse.json({
      available: true,
      enabled: bookedConfig() !== null,
      site: thread.site,
      booked: last?.[0]?.metadata ?? null,
    });
  } catch (error) {
    console.error("[wa-booked] load failed:", (error as Error)?.message);
    return NextResponse.json({ error: "Failed to load" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const form = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!form || typeof form.conversationId !== "string") {
    return NextResponse.json({ error: "Missing conversationId" }, { status: 400 });
  }

  try {
    const thread = await loadThread(session.hotelId, form.conversationId);
    if (!thread) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    const config = bookedConfig();
    if (!config) return NextResponse.json({ error: "Mark as booked isn't switched on yet." }, { status: 400 });

    const built = buildBooked(form, {
      conversationId: thread.conv.id,
      phone: thread.conv.phone,
      guestName: thread.site?.name ?? thread.conv.guest_name,
      siteRef: thread.site?.siteRef,
    });
    if ("error" in built) return NextResponse.json({ error: built.error }, { status: 400 });

    const result = await sendBooked(built.payload, config);
    if (result.status !== "booked") return NextResponse.json(result);

    // Only the thread's "Booked" note, with the values the site holds: the bookings row comes from the calendar sync.
    const booked = { booking_ref: built.payload.booking_ref, ...result.booking, site_ref: built.payload.site_ref };
    await logEvent({
      hotelId: session.hotelId,
      conversationId: thread.conv.id,
      phone: thread.conv.phone,
      eventType: EVENT,
      metadata: { ...booked, by: session.email },
    });
    return NextResponse.json({ status: "booked", booked, same: result.same });
  } catch (error) {
    console.error("[wa-booked] failed:", (error as Error)?.message);
    return NextResponse.json({ error: "Failed to mark as booked" }, { status: 500 });
  }
}
