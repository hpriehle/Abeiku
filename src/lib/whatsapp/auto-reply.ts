// One automatic text to a guest's first message ever, for hotels switched on in
// WHATSAPP_AUTOREPLY_HOTELS (unset = off). A person still has to answer the chat.
// See docs/whatsapp-auto-reply.md.

import { getConversation, type Hotel } from "@/lib/db";
import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import { recordMessage } from "./chat-logger";
import { GraphError, graphFetch } from "./graph";
import { inboundPreview } from "./inbound";
import type { WhatsAppMessage } from "./types";

const SEND_TIMEOUT_MS = 4000;
/** The text names Aracuya, so no other hotel may send it, whatever the switch says. */
const TEXT_HOTEL = "aracuya";
/** Not something a guest wrote: a reaction, or WhatsApp's own notice (e.g. a changed number). */
const NOT_A_MESSAGE = ["reaction", "system"];

export function autoReplyOn(hotelSlug: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const on = (env.WHATSAPP_AUTOREPLY_HOTELS ?? "").split(",").map((s) => s.trim());
  return hotelSlug === TEXT_HOTEL && on.includes(hotelSlug);
}

/** "My dates: Jan 8" is filled; "My dates: " is not, whatever the next line says. */
const filled = (text: string, label: string) => new RegExp(`^[^\\S\\r\\n]*${label}:.*[\\p{L}\\p{N}]`, "imu").test(text);

const SITE_DATES = /\bfrom [a-z]{3,9} \d{1,2}, \d{4} to [a-z]{3,9} \d{1,2}, \d{4}/i;

/** The formats are aracuya.com's prefilled messages (its src/lib/booking/whatsapp.ts). */
export function autoReplyText(text: string): string {
  const dates = SITE_DATES.test(text) || filled(text, "My dates") || (filled(text, "Check-in") && filled(text, "Check-out"));
  if (!dates) {
    return "Hi, thanks for writing to Aracuya! Which dates are you looking at, and how many guests? You can see open dates here: https://aracuya.com/reserve";
  }
  const reply = "Hi, thanks for writing to Aracuya! We have your dates and will confirm them with you shortly.";
  return filled(text, "Guests") ? reply : `${reply} How many guests will you be?`;
}

/** The last 9 digits: the same for "+233 55 154 2355", "00233551542355" and "055 154 2355". */
const tail = (phone: string) => phone.replace(/\D/g, "").slice(-9);

/** The hotel's own people, or a partner of any hotel. Throws when it can't tell. */
async function isTeamOrPartner(hotel: Hotel, phone: string): Promise<boolean> {
  if (hotel.alert_whatsapp === undefined) throw new Error("hotels.alert_whatsapp is missing");
  const team = [hotel.alert_whatsapp, hotel.contact_phone, hotel.momo_phone].flatMap((v) => (v ?? "").split(/[,;/]/));
  if (team.some((n) => tail(n) === tail(phone))) return true;
  const { data, error } = await supabase.from("influencers").select("id").like("whatsapp", `%${tail(phone)}`).limit(1);
  if (error) throw error;
  return data.length > 0;
}

/** True when `messageId` is the chat's earliest stored guest message and nobody at the hotel has written yet. */
async function isFirstUnanswered(hotelId: string, conversationId: string, messageId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("chat_messages")
    .select("direction, message_type, wa_message_id")
    .eq("hotel_id", hotelId)
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  if (data.some((m) => m.direction === "outbound")) return false;
  return data.find((m) => !NOT_A_MESSAGE.includes(m.message_type))?.wa_message_id === messageId;
}

/** One conditional update, so of several webhooks at the same instant only one gets true. */
async function claim(conversationId: string, context: object): Promise<boolean> {
  const { data, error } = await supabase
    .from("conversations")
    .update({ context: { ...context, auto_reply_at: new Date().toISOString() } })
    .eq("id", conversationId)
    .is("context->>auto_reply_at", null)
    .select("id");
  if (error) throw error;
  return data.length > 0;
}

/** Call after the message is stored and the inbox alert is out. One try. Never throws: a failure raises an ops alert. */
export async function sendAutoReply(hotel: Hotel, message: WhatsAppMessage, phone: string): Promise<void> {
  if (!autoReplyOn(hotel.slug) || hotel.whatsapp_booking_bot_enabled || NOT_A_MESSAGE.includes(message.type)) return;
  let step = "checks failed, nothing was sent";
  try {
    if (await isTeamOrPartner(hotel, phone)) return;
    const conversation = await getConversation(hotel.id, phone);
    if (!conversation || !(await isFirstUnanswered(hotel.id, conversation.id, message.id))) return;
    if (!hotel.whatsapp_access_token || !hotel.whatsapp_phone_number_id) throw new Error("no WhatsApp credentials");
    if (!(await claim(conversation.id, conversation.context))) return;

    step = "send failed or timed out";
    const body = autoReplyText(inboundPreview(message));
    const sent = await graphFetch<{ messages?: { id: string }[] }>(`${hotel.whatsapp_phone_number_id}/messages`, hotel.whatsapp_access_token, {
      body: { messaging_product: "whatsapp", to: phone, type: "text", text: { body } },
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });

    step = "sent, but not stored in the inbox";
    const stored = await recordMessage({
      hotelId: hotel.id,
      conversationId: conversation.id,
      phone,
      direction: "outbound",
      messageType: "text",
      body,
      waMessageId: sent.messages?.[0]?.id,
      senderType: "bot",
      guestState: conversation.guest_state,
      step: conversation.step,
      stillWaiting: true,
    });
    if (!stored) throw new Error("chat_messages insert failed");
  } catch (err) {
    // Meta's own error text can repeat the guest's number: only its codes.
    const e = err as Error & { code?: string };
    const detail = err instanceof GraphError ? `Meta ${err.status}, code ${err.code ?? "none"}` : `${e?.name ?? "Error"}: ${e?.code ?? e?.message}`;
    await opsAlert("whatsapp-auto-reply", `WhatsApp automatic first reply for ${hotel.slug}: ${step}`, detail);
  }
}
