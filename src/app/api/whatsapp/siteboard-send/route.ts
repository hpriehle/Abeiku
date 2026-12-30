import { NextRequest, NextResponse } from "next/server";
import { getConversation, getHotelBySlug, getLastInboundMessageTime } from "@/lib/db";
import { hotelStorage } from "@/lib/hotel-context";
import { opsAlert } from "@/lib/ops/alerts";
import { isAuthorized } from "@/lib/partner/booking-report";
import { supabase } from "@/lib/supabase/client";
import { messageStored, recordMessage } from "@/lib/whatsapp/chat-logger";
import { sendText } from "@/lib/whatsapp/client";
import { hubSyncOn, SITEBOARD_SENDER } from "@/lib/whatsapp/hub-sync";

type Code = "window_closed" | "no_chat" | "not_connected" | "bad_request" | "meta_error";
const fail = (status: number, code: Code, error: string) => NextResponse.json({ ok: false, code, error }, { status });

const WINDOW_MS = 24 * 60 * 60 * 1000;
const WINDOW_CLOSED = "It has been more than 24 hours since the guest's last message, so WhatsApp doesn't allow a reply here.";

// Server-to-server (Siteboard): send a typed reply to a guest who has a chat with the hotel.
// Auth: Authorization: Bearer $SITEBOARD_WHATSAPP_KEY (unset = off). See docs/whatsapp-hub-sync.md.
export async function POST(request: NextRequest) {
  const key = process.env.SITEBOARD_WHATSAPP_KEY;
  if (!key) return fail(503, "not_connected", "Replying from Siteboard is not switched on.");
  if (!isAuthorized(request.headers.get("authorization"), key)) return fail(401, "bad_request", "Wrong key.");

  const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { hotel: slug, to, body, client_id: clientId } = input ?? {};
  if (typeof slug !== "string" || !slug) return fail(400, "bad_request", "hotel is required.");
  if (typeof to !== "string" || !/^\+\d{8,15}$/.test(to)) return fail(400, "bad_request", "to must be + and digits.");
  if (typeof body !== "string" || !body.trim()) return fail(400, "bad_request", "The message is empty.");
  if (body.length > 4096) return fail(400, "bad_request", "The message is too long for WhatsApp (4096 characters at most).");
  if (typeof clientId !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)) {
    return fail(400, "bad_request", "client_id must be a UUID.");
  }
  if (!hubSyncOn(slug)) return fail(403, "not_connected", "Replying from Siteboard is not switched on for this hotel.");

  const sends = () => supabase.from("whatsapp_siteboard_sends");
  // This client_id was used before: answer with that send, or say its outcome is unknown.
  const repeat = async () => {
    const { data, error } = await sends().select("wa_message_id").eq("client_id", clientId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    if (data.wa_message_id) return NextResponse.json({ ok: true, id: data.wa_message_id });
    return fail(409, "meta_error", "This message may already have been sent. Check the chat in WhatsApp before sending it again.");
  };

  try {
    const earlier = await repeat();
    if (earlier) return earlier;

    const hotel = await getHotelBySlug(slug);
    if (!hotel?.whatsapp_access_token || !hotel.whatsapp_phone_number_id) {
      return fail(409, "not_connected", "WhatsApp is not connected for this hotel.");
    }
    const phone = to.slice(1);
    const conversation = await getConversation(hotel.id, phone);
    const lastInbound = conversation && (await getLastInboundMessageTime(hotel.id, conversation.id));
    if (!conversation) return fail(404, "no_chat", "This guest has no WhatsApp chat with the hotel.");
    if (!lastInbound || Date.now() - Date.parse(lastInbound) >= WINDOW_MS) return fail(409, "window_closed", WINDOW_CLOSED);

    // The claim comes before the send: of two calls at once only one gets past the primary key.
    const claim = await sends().insert({ client_id: clientId, hotel_id: hotel.id });
    if (claim.error) {
      const taken = claim.error.code === "23505" && (await repeat());
      if (taken) return taken;
      throw new Error(claim.error.message);
    }

    let id: string | undefined;
    try {
      const sent = await hotelStorage.run({ hotelId: hotel.id, hotel }, () => sendText(phone, body));
      id = sent?.messages?.[0]?.id;
      if (!id) throw new Error("Meta answered without a message id");
    } catch (err) {
      // client.ts throws "WhatsApp API error: <status> <json>".
      const text = (err as Error)?.message ?? "";
      const refused = /^WhatsApp API error: 4\d\d /.test(text);
      if (!refused) {
        // No clear answer (timeout, 5xx): Meta may have sent it, so the client_id stays used.
        console.error("[siteboard-send] outcome unknown:", (err as Error)?.name);
        return fail(502, "meta_error", "WhatsApp didn't confirm the message. Check the chat in WhatsApp before sending it again.");
      }
      // Meta refused it: nothing was sent, so the same client_id may try again.
      await sends().delete().eq("client_id", clientId);
      if (/"code":\s*131047\b/.test(text)) return fail(409, "window_closed", WINDOW_CLOSED);
      const reason = text.match(/"message":\s*"([^"]+)"/)?.[1];
      return fail(502, "meta_error", `WhatsApp refused the message${reason ? `: ${reason}` : "."}`);
    }

    // Sent. From here the answer is ok, whatever happens to our own bookkeeping.
    const save = async () => {
      if (await messageStored(hotel.id, id)) {
        // Meta's echo got here first: that row is this message.
        const { error } = await supabase.from("chat_messages").update({ sender_name: SITEBOARD_SENDER }).eq("hotel_id", hotel.id).eq("wa_message_id", id);
        return !error;
      }
      return recordMessage({
        hotelId: hotel.id,
        conversationId: conversation.id,
        phone,
        direction: "outbound",
        messageType: "admin_reply",
        body,
        rawPayload: { client_id: clientId },
        waMessageId: id,
        senderType: "admin",
        senderName: SITEBOARD_SENDER,
        guestState: conversation.guest_state,
        step: conversation.step,
      });
    };
    try {
      const [claimed, saved] = await Promise.all([sends().update({ wa_message_id: id }).eq("client_id", clientId), save()]);
      if (claimed.error || !saved) throw new Error(claimed.error?.message ?? "chat_messages write failed");
    } catch (err) {
      await opsAlert("whatsapp-siteboard-send", `A reply from Siteboard for ${slug} was sent but not fully saved`, err);
    }
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    await opsAlert("whatsapp-siteboard-send", `A reply from Siteboard for ${slug} could not be sent`, err);
    return fail(500, "meta_error", "The message was not sent. Try again in a moment.");
  }
}
