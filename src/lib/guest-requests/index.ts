// What a guest with a paid stay writes: the stay module first, then a meal order, the hotel's own
// information (Settings > Guest info) and problems. Whatever the hotel has to do goes to the manager's
// WhatsApp (alerts.ts). A guest who is still asking never gets this far: see whatsapp/inbound.ts.

import type { Hotel } from "@/lib/db";
import { hotelStorage } from "@/lib/hotel-context";
import { addDays } from "@/lib/bookings/calendar-view";
import { loadStays, guestPhone, type GuestStay } from "@/lib/lifecycle/stays";
import { opsAlert } from "@/lib/ops/alerts";
import { handleStayMessage } from "@/lib/stay";
import { isCourtesy, isProblem, needsNothing } from "@/lib/stay/parse";
import { supabase } from "@/lib/supabase/client";
import { recordMessage } from "@/lib/whatsapp/chat-logger";
import { sendText } from "@/lib/whatsapp/client";
import { KIND_WORDS } from "@/lib/whatsapp/inbox-alert";
import type { Conversation, WhatsAppMessage } from "@/lib/whatsapp/types";
import { queueAlert } from "./alerts";
import { isOpen, markNeedsPerson } from "./chats";
import { menuItems, orderText, parseOrder } from "./order";

export { botIsQuiet, markNeedsPerson } from "./chats";

/** hotels columns of docs/go-live-bot-people.sql; undefined before it ran. */
export type GuestInfoHotel = Hotel & { wifi_name?: string | null; breakfast_hours?: string | null; house_notes?: string | null };

const FEEDBACK = "Thank you for telling us. We've passed it on to our team.";
const GLAD = "Thank you. We hope to see you again.";
/** The thanks message is at most this old when we still take what they write as the answer to it. */
const FEEDBACK_DAYS = 14;
const BOOKS_AGAIN = /^(book|reserve)\b|\b(want|like|love|need|can|could|may|how|please|is|are|do)\b[^.!]*\b(book|reserve|availab\w*)\b|\d[^.!]*\b(free|available)\b/;
const PERSON = "A person from our team will answer you here.";
const BREAKFAST_HOURS = /^(what time|when|what hours|until when|till when|from when|how late)\b[^?.!]*\bbreakfast\b[^?.!\d]*[?.!]*$/;
const HOUSE_NOTES = /\b(house|hotel|villa) (rules|notes|info|information)\b|\bwhat are the rules\b/;

const HELLO = /^(hi+|hello|hey|good (morning|afternoon|evening)|menu|start)( there| again| all)?[\s!.,]*$/;
/** Steps in which the booking bot waits for typed text. Not room_service_order: an order goes to a person. */
const TYPED_STEPS = new Set<Conversation["step"]>(["guest_count", "date_selection", "modify_dates", "guest_info", "momo_number_input", "momo_otp_input"]);

/** The guest's paid stay that is not over; null = still asking. Throws on a database error. */
export async function paidStay(hotelId: string, phone: string): Promise<GuestStay | null> {
  const mine = guestPhone(phone);
  return (await loadStays(hotelId, new Date().toISOString().slice(0, 10))).find((s) => s.phone === mine && isOpen(s)) ?? null;
}

export function textOf(message: WhatsAppMessage): string {
  return (message.text?.body ?? message.button?.text ?? message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? "").trim();
}

/** A thanks, an ok or a reaction: nobody is waiting for an answer. */
export function needsNoAnswer(message: WhatsAppMessage): boolean {
  if ((message.type as string) === "reaction") return true;
  const text = message.text?.body;
  if (text === undefined) return false;
  return !text.toLowerCase().replace(/\b(ok|okay|thanks?|thank you|thx|you|so|very|much|great|perfect|noted|alright|cool|nice|bye|good ?night|will do|got it|no problem)\b/g, "").match(/[\p{L}\p{N}?]/u);
}

/** `Asks: "..."`, or `Sent: Photo` for a message without text. */
export function asksText(message: WhatsAppMessage): string {
  const text = textOf(message).replace(/\s+/g, " ").slice(0, 300);
  return text ? `Asks: "${text}"` : `Sent: ${KIND_WORDS[message.type] ?? "Message"}`;
}

/** The hotel has something to do for a booked guest: alert the manager, and mark the chat when the guest waits for a person. */
export async function requestForManager(hotel: Hotel, chat: Pick<Conversation, "id" | "phone">, stay: GuestStay, text: string, waits: boolean): Promise<void> {
  const queued = await queueAlert({ hotelId: hotel.id, conversationId: chat.id, guest: stay.booking.guest_name, room: stay.rooms, text });
  if (waits || !queued) await markNeedsPerson(hotel.id, chat.phone, text);
}

/** Answers a guest with a paid stay. False = nothing was done, the booking bot may answer. Never throws. */
export async function answerBooked(hotel: GuestInfoHotel, chat: Conversation, stay: GuestStay, message: WhatsAppMessage): Promise<boolean> {
  const say = (body: string) => sendBotText(hotel, chat, body);
  // The stay module answers "The wifi password is …": give it the network's name along with it.
  const forStay: Hotel = {
    ...hotel,
    wifi_password: hotel.wifi_password && hotel.wifi_name ? `${hotel.wifi_password}\nNetwork: ${hotel.wifi_name}` : hotel.wifi_password,
  };
  let result: Awaited<ReturnType<typeof handleStayMessage>> = { status: "not_handled" };
  try {
    result = await handleStayMessage(forStay, chat.phone, message);
  } catch (err) {
    await opsAlert("stay-messages", `A message of a booked guest of ${hotel.name} was not read by the stay module`, err);
  }
  if (result.status === "handled") {
    if (result.request) await requestForManager(hotel, chat, stay, result.request.text, false);
    return true;
  }

  // Buttons and lists belong to the booking bot.
  if (result.status === "not_handled" && message.interactive) return false;
  const text = textOf(message);
  const lower = text.toLowerCase().replace(/[’‘`]/g, "'");

  const order = parseOrder(text, menuItems(hotel));
  if (order) {
    const list = orderText(order, hotel.currency);
    await say(`We have your order: ${list}.`);
    await requestForManager(hotel, chat, stay, `Order: ${list}. Message: "${text.replace(/\s+/g, " ")}"`, true);
    return true;
  }

  // One plain question the hotel wrote the answer to.
  const question = lower.replace(/^(hi|hello|hey|good (morning|afternoon|evening)|please)\b[\s,.!]*/, "");
  if (hotel.breakfast_hours && BREAKFAST_HOURS.test(question)) {
    await say(`Breakfast is ${hotel.breakfast_hours}.`);
    return true;
  }
  if (hotel.house_notes && text.length < 100 && HOUSE_NOTES.test(question)) {
    await say(hotel.house_notes);
    return true;
  }

  if (result.status === "needs_person") {
    // Only the question itself in the request: the stay module had nothing to answer.
    if (/^asks:/i.test(result.request.text)) await say(PERSON);
    await requestForManager(hotel, chat, stay, result.request.text, true);
    return true;
  }
  // The booking bot answers what it does not understand with its menu, so only a hello, a thanks and an
  // answer to its own question go there. Anything else is for a person.
  if (text && !isProblem(text) && (HELLO.test(lower) || needsNoAnswer(message) || (await answersBookingBot(chat, text)))) return false;
  await say(PERSON);
  await requestForManager(hotel, chat, stay, asksText(message), true);
  return true;
}

/**
 * The answer to the thanks message, "is there anything we could have done better?", and what they write
 * right after it. False = nothing was done: something else was said since, or they want to book again. Never throws.
 */
export async function answerFeedback(hotel: Hotel, chat: Conversation, message: WhatsAppMessage): Promise<boolean> {
  try {
    const text = textOf(message);
    const lower = text.toLowerCase();
    if (message.interactive || HELLO.test(lower) || BOOKS_AGAIN.test(lower)) return false;
    const { data, error } = await supabase
      .from("chat_messages")
      .select("body, raw_payload")
      .eq("conversation_id", chat.id)
      .eq("direction", "outbound")
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(error.message);
    // Nothing but our own answers to it since.
    const last = data?.find((m) => ![FEEDBACK, GLAD, PERSON].includes(m.body));
    if (last?.raw_payload?.template?.name !== "stay_thanks") return false;
    const mine = guestPhone(chat.phone);
    const stay = (await loadStays(hotel.id, addDays(new Date().toISOString().slice(0, 10), -FEEDBACK_DAYS))).findLast((s) => s.phone === mine);
    if (!stay) return false;

    if (text && (isCourtesy(text) || needsNothing(text) || needsNoAnswer(message))) {
      await sendBotText(hotel, chat, GLAD);
      return true;
    }
    const asks = text.includes("?");
    await sendBotText(hotel, chat, asks ? PERSON : FEEDBACK);
    await requestForManager(hotel, chat, stay, asks || !text ? asksText(message) : `After the stay: "${text.replace(/\s+/g, " ").slice(0, 900)}"`, true);
    return true;
  } catch (err) {
    await opsAlert("guest-request", `An answer to the thanks message of ${hotel.name} was not read`, err);
    return false;
  }
}

/** The booking bot asked for something to type less than 30 minutes ago, and this looks like it: short or with a number, no question. */
async function answersBookingBot(chat: Conversation, text: string): Promise<boolean> {
  if (!TYPED_STEPS.has(chat.step) || /\?|\bplease\b/i.test(text) || (!/\d/.test(text) && text.split(/\s+/).length > 4)) return false;
  const { data, error } = await supabase
    .from("chat_messages")
    .select("step")
    .eq("conversation_id", chat.id)
    .eq("sender_type", "bot")
    .gte("created_at", new Date(Date.now() - 30 * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(1);
  return !error && !!data?.[0]?.step; // our own answers have no step; unknown: a person
}

/** The guest wrote seconds ago, so free text is fine. An answer that fails never stops the request. */
async function sendBotText(hotel: Hotel, chat: Conversation, body: string): Promise<void> {
  try {
    const sent = await hotelStorage.run({ hotelId: hotel.id, hotel }, () => sendText(chat.phone, body));
    await recordMessage({
      hotelId: hotel.id,
      conversationId: chat.id,
      phone: chat.phone,
      direction: "outbound",
      messageType: "text",
      body,
      waMessageId: sent?.messages?.[0]?.id,
      senderType: "bot",
      guestState: chat.guest_state, // no step: it is not the booking bot asking (answersBookingBot)
    });
  } catch (err) {
    await opsAlert("guest-request-answer", `An answer to a booked guest of ${hotel.name} was not sent`, err);
  }
}
