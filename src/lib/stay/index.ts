// Answers a guest who has a paid current or upcoming stay: breakfast time, dietary needs, arrival
// time, wifi, meals. The one entry is handleStayMessage(). Needs docs/go-live-stay.sql.

import { getConversation, upsertConversation, type Hotel } from "@/lib/db";
import { addDays } from "@/lib/bookings/calendar-view";
import { hotelStorage } from "@/lib/hotel-context";
import { dayText, guestPhone, loadStays, stayMessagesOn, type GuestStay, type StayRow } from "@/lib/lifecycle/stays";
import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import { recordMessage } from "@/lib/whatsapp/chat-logger";
import { sendButtons, sendText } from "@/lib/whatsapp/client";
import type { ButtonAction, WhatsAppMessage } from "@/lib/whatsapp/types";
import { clockText, parseStayText, type Asked, type Understood } from "./parse";

/** For the manager alert (template stay_guest_request). */
export interface StayRequest {
  guest: string;
  room: string;
  text: string;
}

export type StayResult =
  /** Not ours: no paid stay, switched off, or not understood. Nothing was sent or stored. */
  | { status: "not_handled" }
  /** Answered. `request` is there when the hotel has something to do. */
  | { status: "handled"; request?: StayRequest }
  /** Only a person can answer (part of) this. What was understood is stored and answered. */
  | { status: "needs_person"; request: StayRequest };

const DAILY_YES = "stay_daily_yes";
const DAILY_NO = "stay_daily_no";
const BREAKFAST = "stay_breakfast_";
const BREAKFAST_BUTTONS: ButtonAction[] = ["7 AM", "8 AM", "9 AM"].map((title) => ({ id: BREAKFAST + title[0], title }));

/** What we asked this guest last; decides what a bare "8" or "no" means. */
async function lastAsked(stay: GuestStay): Promise<Asked> {
  const { data, error } = await supabase
    .from("stay_messages")
    .select("message, template, created_at")
    .eq("stay_key", stay.key)
    .in("status", ["sent", "sending", "unconfirmed"])
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const last = data?.[0];
  const dailyAt = stay.booking.breakfast_daily_asked_at;
  if (dailyAt && stay.booking.breakfast_daily === null && !stay.booking.breakfast_daily_time && Date.parse(dailyAt) >= Date.parse(last?.created_at ?? dailyAt)) return "daily";
  if (last?.template?.startsWith("stay_breakfast_next")) return "morning";
  return last?.message === "tomorrow" ? "arrival" : last?.message === "breakfast" ? "breakfast" : null;
}

const clock = (time: string) => clockText(Number(time.slice(0, 2)), Number(time.slice(3, 5)));

/** The morning a breakfast time is for; null when the guest has left by then. */
function breakfastDay(b: StayRow, u: Understood, now: Date): string | null {
  const today = now.toISOString().slice(0, 10);
  const day =
    today <= b.check_in
      ? addDays(b.check_in, 1)
      : u.day === "today" || (!u.day && now.toISOString().slice(11, 16) < u.breakfast!)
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
  if (!stayMessagesOn(hotel)) return none;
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

  // The breakfast template's buttons come back as type "button", with their text only.
  const pressed = message.button || buttonId?.startsWith(BREAKFAST);
  const asked: Asked = pressed ? "breakfast" : await lastAsked(stay);
  const u: Understood | null = buttonId === DAILY_YES ? { daily: true } : buttonId === DAILY_NO ? { daily: false } : parseStayText(text, asked);
  if (!u) return none;

  const asks = `asks: "${text.replace(/\s+/g, " ").slice(0, 900)}"`;
  // The time makes no sense now, but what they can't eat must still reach a person.
  const unusable: StayResult =
    u.diet || u.person ? { status: "needs_person", request: { guest: b.guest_name, room: stay.rooms, text: `A${asks.slice(1)}` } } : none;

  const patch: Partial<StayRow> = {};
  const replies: string[] = [];
  const request: string[] = [];
  let buttons: ButtonAction[] | undefined;
  let person = u.person ?? false;

  if (u.arrival) {
    if (today > b.check_in) return unusable; // already here: about something else
    patch.arrival_time = u.arrival;
    request.push(`Arrives around ${u.arrival}`);
    const [, h, half] = /^(\d+)\S* (AM|PM)/.exec(u.arrival)!;
    const early = (Number(h) % 12) + (half === "PM" ? 12 : 0) < Number(hotel.check_in_time.slice(0, 2));
    replies.push(early ? `Noted, you arrive around ${u.arrival}, and check-in is from ${clock(hotel.check_in_time)}.` : `See you around ${u.arrival}.`);
  }

  let when = "";
  // "8 every morning": no need to ask it.
  const everyMorning = !!u.breakfast && !!u.daily;
  if (u.breakfast) {
    const day = breakfastDay(b, u, now);
    if (!day) return unusable;
    // A new time is for that morning only, until they say every morning.
    Object.assign(patch, { breakfast_time: u.breakfast, breakfast_date: day, breakfast_daily: everyMorning || null, ...(everyMorning && { breakfast_daily_time: u.breakfast }) });
    when = everyMorning && day < b.check_out ? "every morning" : day === today ? "today" : day === addDays(today, 1) ? "tomorrow" : `on ${dayText(day)}`;
    request.push(`Breakfast at ${clock(u.breakfast)} ${when === "every morning" ? when : `on ${dayText(day)}`}`);
  }
  if (u.daily !== undefined && !everyMorning) {
    if (!b.breakfast_time) return unusable;
    patch.breakfast_daily = u.daily;
    patch.breakfast_daily_time = u.daily ? b.breakfast_time : null;
    const time = clock(b.breakfast_time);
    const only = dayText(b.breakfast_date!);
    request.push(u.daily ? `Breakfast at ${time} every morning` : `Breakfast at ${time} on ${only} only`);
    replies.push(u.daily ? `Breakfast is at ${time} every morning.` : `Breakfast is at ${time} on ${only} only.`);
  }

  const diet = u.diet;
  if (diet !== undefined) {
    // Never lose an allergy to a later "no" or to a second one.
    const known = b.dietary_needs ?? "";
    patch.dietary_needs = !diet || `; ${known}; `.includes(`; ${diet}; `) ? known : [known, diet].filter(Boolean).join("; ");
    if (!diet) request.push("no dietary needs");
    else if (!person) request.push(`diet: "${diet.slice(0, 900)}"`);
  }
  // Their words or none at all, never a summary.
  const dietNote = diet ? (diet.length <= 120 ? `we've noted "${diet}"` : "we've noted what you wrote about food") : "";
  if (u.breakfast) {
    replies.push(`Breakfast is at ${clock(u.breakfast)} ${when}${dietNote && `, and ${dietNote}`}.`);
  } else if (diet !== undefined && asked === "breakfast" && !b.breakfast_time) {
    replies.push(`${dietNote && `W${dietNote.slice(1)}. `}What time would you like breakfast tomorrow?`);
    buttons = BREAKFAST_BUTTONS;
  } else if (diet !== undefined) {
    replies.push(diet ? `W${dietNote.slice(1)}.` : "Noted, no dietary needs.");
  }

  if (u.wifi) {
    // The password only once they are due to be here.
    if (hotel.wifi_password && today >= b.check_in) replies.push(`The wifi password is ${hotel.wifi_password}`);
    else person = true;
  }
  if (u.menu) {
    const menu = menuText(hotel);
    if (menu) replies.push(menu);
    else person = true;
  }

  if (Object.keys(patch).length) {
    const { error } = await supabase
      .from("bookings")
      .update({ ...patch, updated_at: now.toISOString() })
      .eq("hotel_id", hotel.id)
      .eq("id", b.id);
    if (error) throw new Error(error.message);
  }

  // Only with another breakfast to come after this one, and only once: the empty column is the guard.
  if (u.breakfast && !everyMorning && patch.breakfast_date! < b.check_out && !b.breakfast_daily_asked_at) {
    const { data } = await supabase
      .from("bookings")
      .update({ breakfast_daily_asked_at: now.toISOString() })
      .eq("id", b.id)
      .is("breakfast_daily_asked_at", null)
      .select("id");
    if (data?.length) {
      replies.push("Same time every morning?");
      buttons = [
        { id: DAILY_YES, title: "Yes" },
        { id: DAILY_NO, title: "No" },
      ];
    }
  }

  if (replies.length) await reply(hotel, stay, replies.join(" "), buttons);

  if (person) request.push(diet && u.person ? `diet to check: ${asks.slice(6)}` : asks);
  const words = request.join(", ");
  const forManager: StayRequest = { guest: b.guest_name, room: stay.rooms, text: words.charAt(0).toUpperCase() + words.slice(1) };
  if (person) return { status: "needs_person", request: forManager };
  return request.length ? { status: "handled", request: forManager } : { status: "handled" };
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
