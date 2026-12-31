import { NextRequest, NextResponse } from "next/server";
import { getConversation, getHotelBySlug, upsertConversation } from "@/lib/db";
import { hotelStorage } from "@/lib/hotel-context";
import { opsAlert } from "@/lib/ops/alerts";
import { isAuthorized } from "@/lib/partner/booking-report";
import { supabase } from "@/lib/supabase/client";
import { recordMessage } from "@/lib/whatsapp/chat-logger";
import { sendTemplate } from "@/lib/whatsapp/client";

const TEMPLATE = { name: "booking_request_received", language: "en" };
/** The approved template's text, for the inbox. */
const readable = ([name, rooms, dates, total, link]: string[]) =>
  `Hello ${name}, this is Aracuya Villas. We received your booking request for ${rooms}, ${dates}, ${total}. You can reserve it and pay here: ${link} Any questions, just reply here.`;

const FIELDS = ["booking_ref", "phone", "name", "rooms", "dates", "total", "link"] as const;

/** The seven fields, or null when one is missing or malformed. */
function parse(input: unknown): Record<(typeof FIELDS)[number], string> | null {
  const out = {} as Record<(typeof FIELDS)[number], string>;
  for (const f of FIELDS) {
    const v = (input as Record<string, unknown> | null)?.[f];
    // Meta refuses variables with line breaks, tabs or long runs of spaces.
    const text = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
    if (!text || text.length > (f === "link" ? 500 : 100)) return null;
    out[f] = text;
  }
  if (!/^[1-9]\d{7,14}$/.test(out.phone)) return null;
  const url = URL.canParse(out.link) ? new URL(out.link) : null;
  if (url?.protocol !== "https:" || !["aracuya.com", "www.aracuya.com"].includes(url.host) || url.username || url.password) return null;
  return { ...out, link: url.href };
}

const answer = (sent: boolean, reason: string) => NextResponse.json({ sent, reason });

// Server-to-server: aracuya.com reports a filled-in booking form and the guest gets the
// approved WhatsApp template at once. Auth: Authorization: Bearer $ABEIKU_REFERRAL_SECRET.
// 200 {sent, reason}: sent | duplicate | refused | unconfirmed | not_connected.
// Needs docs/go-live-form-message.sql.
export async function POST(request: NextRequest, { params }: { params: Promise<{ hotelSlug: string }> }) {
  if (!isAuthorized(request.headers.get("authorization"), process.env.ABEIKU_REFERRAL_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const form = parse(await request.json().catch(() => null));
  if (!form) return NextResponse.json({ error: "booking_ref, phone, name, rooms, dates, total and an aracuya.com link are required" }, { status: 400 });

  const { hotelSlug } = await params;
  const { phone } = form;
  const sends = () => supabase.from("whatsapp_form_sends");
  // One alert kind per booking: the hourly limit must not hide the next guest.
  const alert = (what: string, err?: unknown) => opsAlert(`whatsapp-form-message:${form.booking_ref}`, `Booking form WhatsApp for ${hotelSlug}, booking ${form.booking_ref}: ${what}`, err);

  try {
    const hotel = await getHotelBySlug(hotelSlug);
    if (!hotel) return NextResponse.json({ error: "Hotel not found" }, { status: 404 });
    if (!hotel.whatsapp_access_token || !hotel.whatsapp_phone_number_id) {
      await alert("not sent, the hotel's WhatsApp is not connected");
      return answer(false, "not_connected");
    }

    // The claim comes before the send: of two requests at once only one gets an id.
    const claim = await supabase.rpc("claim_whatsapp_form_send", {
      p_hotel_id: hotel.id, p_booking_ref: form.booking_ref, p_phone: phone, p_rooms: form.rooms, p_dates: form.dates,
    });
    if (claim.error) throw new Error(claim.error.message);
    if (!claim.data) return answer(false, "duplicate");
    const release = async () => {
      const { error } = await sends().delete().eq("id", claim.data);
      if (error) await alert("a failed send could not be released, so this booking can't be tried again", new Error(error.message));
    };

    let conversation;
    try {
      conversation =
        (await getConversation(hotel.id, phone)) ??
        // "there" is what the site sends when the guest gave no usable name.
        (await upsertConversation(hotel.id, phone, { guest_state: "lead", ...(form.name === "there" ? {} : { guest_name: form.name }) }).catch(async (err) => {
          // The guest's own message made the row in between: use that one.
          const made = await getConversation(hotel.id, phone);
          if (!made) throw err;
          return made;
        }));
    } catch (err) {
      await release();
      throw err;
    }

    const bodyParams = [form.name, form.rooms, form.dates, form.total, form.link];
    const log = (result: { waMessageId?: string; waFailure?: string }) =>
      recordMessage({
        hotelId: hotel.id,
        conversationId: conversation.id,
        phone,
        direction: "outbound",
        // "template" from a "bot": neither the hub nor the inbox alert takes it for a person's answer.
        messageType: "template",
        senderType: "bot",
        body: readable(bodyParams),
        rawPayload: { template: { ...TEMPLATE, bodyParams }, booking_ref: form.booking_ref },
        guestState: conversation.guest_state,
        step: conversation.step,
        ...result,
      });

    let id: string | undefined;
    try {
      id = await hotelStorage.run({ hotelId: hotel.id, hotel }, () => sendTemplate(phone, { ...TEMPLATE, bodyParams }, AbortSignal.timeout(8000)));
      if (!id) throw new Error("Meta answered without a message id");
    } catch (err) {
      // client.ts throws "WhatsApp API error: <status> <json>".
      const text = (err as Error)?.message ?? "";
      const refused = /^WhatsApp API error: 4\d\d /.test(text);
      const code = text.match(/"code":\s*(\d+)/)?.[1];
      const why = [code, text.match(/"message":\s*"([^"]+)"/)?.[1]].filter(Boolean).join(": ");
      // No clear answer (timeout, 5xx): Meta may have sent it, so the claim stays.
      if (refused) await release();
      await log({ waFailure: refused ? why || "WhatsApp refused the message" : "WhatsApp didn't confirm this message. Check with the guest before sending it again." });
      await alert(refused ? `refused by Meta (${code ?? "no code"})` : "Meta gave no clear answer; the guest may not have it");
      return answer(false, refused ? "refused" : "unconfirmed");
    }

    // Sent. From here the answer is sent, whatever happens to our own bookkeeping.
    const [claimed, logged] = await Promise.all([sends().update({ wa_message_id: id }).eq("id", claim.data), log({ waMessageId: id })]);
    if (claimed.error || !logged) await alert("sent, but not fully saved", new Error(claimed.error?.message ?? "chat_messages write failed"));
    return answer(true, "sent");
  } catch (err) {
    await alert("could not be sent", err);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}
