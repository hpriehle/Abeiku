// Answers a guest who has a paid current or upcoming stay: breakfast time, dietary needs, arrival
// time, wifi, meals. The one entry is handleStayMessage(). Needs docs/go-live-stay.sql.

import { getConversation, upsertConversation, type Hotel } from "@/lib/db";
import { addDays } from "@/lib/bookings/calendar-view";
import { hotelStorage } from "@/lib/hotel-context";
import { dayText, guestPhone, loadStays, stayMessagesOn, type GuestStay, type StayRow } from "@/lib/lifecycle/stays";
import { opsAlert } from "@/lib/ops/alerts";
import { menuItems, parseOrder } from "@/lib/guest-requests/order";
import { supabase } from "@/lib/supabase/client";
import { recordMessage } from "@/lib/whatsapp/chat-logger";
import { sendButtons, sendText } from "@/lib/whatsapp/client";
import type { ButtonAction, WhatsAppMessage } from "@/lib/whatsapp/types";
import { arrivalTime, bareNone, bareTime, bareYesNo, breakfastTime, clockText, isCourtesy, isProblem, isRequest, namesDiet, needsNothing, question, saysLimit } from "./parse";

/** For the manager alert (template stay_guest_request). */
export interface StayRequest {
  guest: string;
  room: string;
  text: string;
}

export type StayResult =
  /** Not ours: no paid stay, switched off, or nothing we asked. Nothing was sent or stored. */
  | { status: "not_handled" }
  /** Answered. `request` is there when the hotel has something to do. */
  | { status: "handled"; request?: StayRequest }
  /**
   * A person has to read this. `Wrote: "..."`: the guest was answered. `Asks: "..."`: a question we
   * have no answer to, nothing was sent, so the caller tells the guest that a person will answer.
   */
  | { status: "needs_person"; request: StayRequest };

const DAILY_YES = "stay_daily_yes";
const DAILY_NO = "stay_daily_no";
const BREAKFAST = "stay_breakfast_";
const BREAKFAST_BUTTONS: ButtonAction[] = ["7 AM", "8 AM", "9 AM"].map((title) => ({ id: BREAKFAST + title[0], title }));
const DAILY_BUTTONS: ButtonAction[] = [
  { id: DAILY_YES, title: "Yes" },
  { id: DAILY_NO, title: "No" },
];
const ASK_TIME = "What time would you like breakfast?";
const ASK_DAILY = "Same time every morning?";
const NOTED = "Thank you, noted.";
const GOODBYE = "Thank you. Have a safe trip home.";

type Asked =
  | { about: "arrival" | "daily" | "checkout" }
  /** `diet`: it asked what they can't eat as well; a later evening's question asks for the time only. */
  | { about: "breakfast"; diet: boolean; morning: string }
  | null;

/** The question that is still open for this guest; decides what a bare "8" or "no" means. */
async function lastAsked({ key, booking: b }: GuestStay, now: Date): Promise<Asked> {
  const { data, error } = await supabase
    .from("stay_messages")
    .select("message, template, created_at")
    .eq("stay_key", key)
    .in("status", ["sent", "sending", "unconfirmed"])
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const last = data?.[0];
  const dailyAt = b.breakfast_daily_asked_at;
  if (dailyAt && b.breakfast_daily === null && !b.breakfast_daily_time && Date.parse(dailyAt) >= Date.parse(last?.created_at ?? dailyAt)) return { about: "daily" };
  if (last?.message === "tomorrow") return now.toISOString().slice(0, 10) <= b.check_in ? { about: "arrival" } : null;
  if (last?.template === "stay_checkout") return { about: "checkout" };
  const diet = last?.message === "breakfast";
  if (!diet && !last?.template?.startsWith("stay_breakfast_next")) return null;
  const morning = diet ? addDays(b.check_in, 1) : last.message === "checkout" ? b.check_out : last.message.slice("breakfast_".length);
  // Once that breakfast is over, what they write is about something else.
  return now.toISOString() < `${morning}T12` ? { about: "breakfast", diet, morning } : null;
}

const clock = (time: string) => clockText(Number(time.slice(0, 2)), Number(time.slice(3, 5)));

/** The morning a breakfast time is for; null when the guest has left by then. */
function breakfastDay(b: StayRow, time: string, now: Date): string | null {
  const today = now.toISOString().slice(0, 10);
  const day =
    today <= b.check_in
      ? addDays(b.check_in, 1)
      : now.toISOString().slice(11, 16) < time
        ? today
        : addDays(today, 1);
  return day <= b.check_out ? day : null;
}

function menuText(hotel: Hotel): string | null {
  const items = (hotel.room_service_menu ?? []).flatMap((c) => c.items ?? []).filter((i) => i.name);
  return items.length ? `We have ${items.map((i) => (i.price ? `${i.name} (${hotel.currency} ${i.price})` : i.name)).join(", ")}.`.slice(0, 1000) : null;
}

/**
 * Call for an incoming message after it is stored in the inbox, once per message (Meta may deliver a
 * webhook twice). Answers the guest itself. Throws on a database error: treat that as not handled.
 */
export async function handleStayMessage(hotel: Hotel, phone: string, message: WhatsAppMessage): Promise<StayResult> {
  const none: StayResult = { status: "not_handled" };
  if (!stayMessagesOn(hotel, phone)) return none;
  const buttonId = message.interactive?.button_reply?.id;
  const text = (message.text?.body ?? message.button?.text ?? message.interactive?.button_reply?.title ?? "").trim();
  // Any other button belongs to the booking bot.
  if (!text || (message.interactive && !buttonId?.startsWith("stay_"))) return none;

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const from = guestPhone(phone);
  const stay = (await loadStays(hotel.id, today)).find((s) => s.phone === from && s.booking.booking_status !== "checked_out");
  if (!stay) return none;
  const b = stay.booking;

  const time = bareTime(text);
  // The breakfast template's buttons come back as type "button", with their text only.
  const pressed = !!time && (!!message.button || !!buttonId?.startsWith(BREAKFAST));
  if (message.button && !pressed) return none;
  const asked = await lastAsked(stay, now);
  // "Do you need anything before you go?" only gives a meaning to "no thank you".
  const about = pressed ? "breakfast" : asked?.about === "checkout" ? undefined : asked?.about;
  // Still to be asked again: no time for that morning, and the last button is not in the past.
  const timeOpen =
    asked?.about === "breakfast" && !b.breakfast_daily_time && (b.breakfast_date ?? "") < asked.morning && now.toISOString() < `${asked.morning}T09`;

  const quoted = `"${text.replace(/\s+/g, " ").slice(0, 900)}"`;
  const request = (words: string): StayRequest => ({ guest: b.guest_name, room: stay.rooms, text: words });
  const send = (body: string, buttons?: ButtonAction[]) => reply(hotel, stay, body, buttons);
  const noted = () => (timeOpen ? send(`${NOTED} ${ASK_TIME}`, BREAKFAST_BUTTONS) : send(NOTED));

  // 1. A tap, or a message that is nothing but the answer.
  const daily = buttonId === DAILY_YES ? true : buttonId === DAILY_NO ? false : about === "daily" ? bareYesNo(text) : null;
  if (daily !== null) {
    if (!b.breakfast_time) return none;
    await save(hotel, b, { breakfast_daily: daily, breakfast_daily_time: daily ? b.breakfast_time : null });
    const words = `Breakfast at ${clock(b.breakfast_time)} ${daily ? "every morning" : `on ${dayText(b.breakfast_date!)} only`}`;
    await send(`${words.replace(" at ", " is at ")}.`);
    return { status: "handled", request: request(words) };
  }

  const breakfast = time && !time.around && (about === "breakfast" || about === "daily") ? breakfastTime(time) : null;
  const day = breakfast && breakfastDay(b, breakfast, now);
  if (breakfast && day) {
    // A new time is for that morning only, until they say every morning.
    await save(hotel, b, { breakfast_time: breakfast, breakfast_date: day, breakfast_daily: null });
    const when = day === today ? "today" : day === addDays(today, 1) ? "tomorrow" : `on ${dayText(day)}`;
    const body = `Breakfast is at ${clock(breakfast)} ${when}.`;
    if (await mayAskDaily(b, day, now)) await send(`${body} ${ASK_DAILY}`, DAILY_BUTTONS);
    else await send(body);
    return { status: "handled", request: request(`Breakfast at ${clock(breakfast)} on ${dayText(day)}`) };
  }

  const arrival = time && about === "arrival" ? arrivalTime(time) : null;
  if (arrival) {
    await save(hotel, b, { arrival_time: arrival });
    const [, h, half] = /^(\d+)\S* (AM|PM)/.exec(arrival)!;
    const early = (Number(h) % 12) + (half === "PM" ? 12 : 0) < Number(hotel.check_in_time.slice(0, 2));
    await send(early ? `Noted, you arrive around ${arrival}, and check-in is from ${clock(hotel.check_in_time)}.` : `See you around ${arrival}.`);
    return { status: "handled", request: request(`Arrives around ${arrival}`) };
  }

  const no = bareNone(text);
  if (no && (no.named || (asked?.about === "breakfast" && asked.diet))) {
    // Only when nothing is there yet: never lose an allergy to a later "no".
    const { error } = await supabase.from("bookings").update({ dietary_needs: "", updated_at: now.toISOString() }).eq("hotel_id", hotel.id).eq("id", b.id).is("dietary_needs", null);
    if (error) throw new Error(error.message);
    await noted();
    return { status: "handled", request: request(b.dietary_needs ? `Wrote: ${quoted}` : "No dietary needs") };
  }

  if (isCourtesy(text)) {
    if (timeOpen) await send(ASK_TIME, BREAKFAST_BUTTONS);
    else if (about === "daily") await send(ASK_DAILY, DAILY_BUTTONS);
    else if (about === "arrival" && !b.arrival_time) await send("What time do you expect to arrive?");
    else return none;
    return { status: "handled" };
  }

  if (asked?.about === "checkout" && needsNothing(text)) {
    await send(GOODBYE);
    return { status: "handled" };
  }

  // The caller confirms an order.
  if (parseOrder(text, menuItems(hotel))) return none;

  // 2. A question to us.
  const q = question(text);
  const answer = q?.about === "wifi" ? wifiText(hotel, b, today) : q?.about === "menu" ? menuText(hotel) : null;
  if (q?.only || (q && !about && !namesDiet(text))) {
    if (answer) await send(answer);
    if (answer && q.only) return { status: "handled" };
    return !about && q.about === "other" && !/wi-?\s?fi|internet|wlan/i.test(text) ? none : { status: "needs_person", request: request(`Asks: ${quoted}`) };
  }

  // 3. Anything else is not interpreted: a person reads it. Kept with the stay when it says what they
  // don't eat, or when it can be the answer to that question: nothing kept yet, and nothing they ask of us.
  if (!about && !namesDiet(text)) return none;
  const problem = isProblem(text);
  const wants = !!q || problem || isRequest(text);
  const eating = about === "breakfast" || about === "daily";
  const keep = namesDiet(text) || (eating && (saysLimit(text) || (b.dietary_needs === null && !wants)));

  // A person answers these.
  if (problem || (q?.opens && (q.about === "meal" || q.about === "other")) || (wants && !keep && !answer)) {
    if (keep) await keepWords(hotel, b, text);
    return { status: "needs_person", request: request(`Asks: ${quoted}`) };
  }
  // "No" to a later evening's "what time?" is no dietary need, and no reason to ask again.
  if (no && asked?.about === "breakfast") await send(NOTED);
  else {
    if (!breakfast && keep) await keepWords(hotel, b, text);
    if (answer) await send(answer);
    await noted();
  }
  return { status: "needs_person", request: request(`Wrote: ${quoted}`) };
}

/** The password only once they are due to be here. */
const wifiText = (hotel: Hotel, b: StayRow, today: string) => (hotel.wifi_password && today >= b.check_in ? `The wifi password is ${hotel.wifi_password}` : null);

async function save(hotel: Hotel, b: StayRow, patch: Partial<StayRow>): Promise<void> {
  const { error } = await supabase
    .from("bookings")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("hotel_id", hotel.id)
    .eq("id", b.id);
  if (error) throw new Error(error.message);
}

/** Adds the message to dietary_needs, untouched. Two messages at once must not overwrite each other. */
async function keepWords(hotel: Hotel, b: StayRow, text: string): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    const { data: row, error } = await supabase.from("bookings").select("dietary_needs, updated_at").eq("hotel_id", hotel.id).eq("id", b.id).single();
    if (error) throw new Error(error.message);
    const update = supabase
      .from("bookings")
      .update({ dietary_needs: [row.dietary_needs, text].filter(Boolean).join("; "), updated_at: new Date().toISOString() })
      .eq("hotel_id", hotel.id)
      .eq("id", b.id);
    const { data, error: failed } = await (row.updated_at ? update.eq("updated_at", row.updated_at) : update.is("updated_at", null)).select("id");
    if (failed) throw new Error(failed.message);
    if (data?.length) return;
  }
  throw new Error("dietary_needs kept changing");
}

/** Only with another breakfast to come after this one, and only once: the empty column is the guard. */
async function mayAskDaily(b: StayRow, day: string, now: Date): Promise<boolean> {
  if (day >= b.check_out || b.breakfast_daily_asked_at) return false;
  const { data } = await supabase
    .from("bookings")
    .update({ breakfast_daily_asked_at: now.toISOString() })
    .eq("id", b.id)
    .is("breakfast_daily_asked_at", null)
    .select("id");
  return !!data?.length;
}

/** Free text is fine here: the guest wrote seconds ago. A failed answer never loses the request. */
async function reply(hotel: Hotel, stay: GuestStay, body: string, buttons?: ButtonAction[]): Promise<void> {
  try {
    const sent = await hotelStorage.run({ hotelId: hotel.id, hotel }, () => (buttons ? sendButtons(stay.phone, body, buttons) : sendText(stay.phone, body)));
    const chat =
      (await getConversation(hotel.id, stay.phone)) ??
      (await upsertConversation(hotel.id, stay.phone, { guest_state: "booking_pending", guest_name: stay.booking.guest_name }));
    await recordMessage({
      hotelId: hotel.id,
      conversationId: chat.id,
      phone: stay.phone,
      direction: "outbound",
      messageType: buttons ? "interactive_buttons" : "text",
      body,
      rawPayload: buttons ? { buttons } : undefined,
      waMessageId: sent?.messages?.[0]?.id,
      senderType: "bot",
      guestState: chat.guest_state,
      step: chat.step,
    });
  } catch (err) {
    await opsAlert("stay-messages", `An answer to a staying guest of ${hotel.name} was not sent`, err);
  }
}
