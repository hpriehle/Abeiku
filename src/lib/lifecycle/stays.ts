// Which bookings get the guest stay messages, and which message is due when. Ghana time = UTC.

import type { Hotel } from "@/lib/db";
import { addDays } from "@/lib/bookings/calendar-view";
import { supabase } from "@/lib/supabase/client";
import { botAnswers, botOnForAll, testPhones } from "@/lib/whatsapp/inbound";
import { SITE_ROOMS } from "@/lib/whatsapp/site-ref";
import { normalizePhone } from "@/lib/whatsapp/templates";
import type { Booking } from "@/lib/whatsapp/types";

const HOUR = 3_600_000;
/** A message whose moment is further back than this is skipped, not sent. */
const LATE_MS = 6 * HOUR;

/** The bookings row with the columns of supabase-migration-booking-sources.sql and docs/go-live-stay.sql. */
export interface StayRow extends Omit<Booking, "phone"> {
  phone: string | null;
  source: string | null;
  paid_at: string | null;
  arrival_time: string | null;
  breakfast_time: string | null;
  breakfast_date: string | null;
  breakfast_daily: boolean | null;
  breakfast_daily_asked_at: string | null;
  breakfast_daily_time: string | null;
  dietary_needs: string | null;
}

/** One guest's stay: a booking, or the rows of one multi-room booking. */
export interface GuestStay {
  key: string;
  /** The row the stay is recorded on. */
  booking: StayRow;
  /** Digits only, as WhatsApp writes it. */
  phone: string;
  rooms: string;
}

const flagOn = () => process.env.LIFECYCLE_CRON_ENABLED === "true";

/** Guest messages and answers run only with the global flag AND for a phone the bot answers (the hotel's switch, or BOT_TEST_PHONES). */
export function stayMessagesOn(hotel: Hotel, phone: string): boolean {
  return flagOn() && botAnswers(hotel, phone);
}

/** Can any guest of this hotel get them? Who does is up to stayMessagesOn. */
export function stayMessagesPossible(hotel: Hotel): boolean {
  return flagOn() && (botOnForAll(hotel) || testPhones().length > 0);
}

/** "+233 24 123 4567", "0241234567" → "233241234567"; null when it can't be a WhatsApp number. */
export function guestPhone(raw: string | null): string | null {
  const digits = normalizePhone(raw ?? "").replace(/^0(?=\d{9}$)/, "233");
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** Paid website and WhatsApp stays with a phone, not cancelled, leaving on `from` or later; earliest first. */
export async function loadStays(hotelId: string, from: string): Promise<GuestStay[]> {
  const { data, error } = await supabase
    .from("bookings")
    .select("*")
    .eq("hotel_id", hotelId)
    .eq("payment_status", "paid")
    .neq("booking_status", "cancelled")
    .gte("check_out", from)
    .order("check_in")
    .order("id");
  if (error) throw new Error(error.message);

  const groups = new Map<string, StayRow[]>();
  for (const row of (data ?? []) as StayRow[]) {
    // Calendar and OTA imports are never messaged; no source = made in Abeiku.
    if (row.source && row.source !== "aracuya_web" && row.source !== "whatsapp") continue;
    if (!guestPhone(row.phone)) continue;
    const key = row.booking_group_id ?? row.id;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, rows]) => {
    const count = rows.reduce((n, r) => n + (r.rooms_count || 1), 0);
    return { key, booking: rows[0], phone: guestPhone(rows[0].phone)!, rooms: SITE_ROOMS[Math.min(count, SITE_ROOMS.length) - 1] };
  });
}

/** "Fri 8 January" */
export function dayText(date: string, withMonth = true): string {
  const d = new Date(`${date}T00:00:00Z`);
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-GB", { ...o, timeZone: "UTC" });
  return `${part({ weekday: "short" })} ${d.getUTCDate()}${withMonth ? ` ${part({ month: "long" })}` : ""}`;
}

/** "Fri 8 to Sun 10 January", "Sat 30 January to Mon 1 February" */
export function stayDates(checkIn: string, checkOut: string): string {
  return `${dayText(checkIn, checkIn.slice(0, 7) !== checkOut.slice(0, 7))} to ${dayText(checkOut)}`;
}

/** First name; the whole name when it starts with a title ("Mr Mensah"). One line: Meta refuses line breaks. */
export function greetingName(guestName: string): string {
  const name = guestName.trim().replace(/\s+/g, " ").slice(0, 60);
  return /^(mr|mrs|ms|miss|dr|prof|rev)\b/i.test(name) ? name : name.split(" ")[0] || "Guest";
}

export type StaySlot = "booked" | "tomorrow" | "breakfast" | `breakfast_${string}` | "checkout" | "thanks";

export interface StayMessage {
  slot: StaySlot;
  template: string;
  params: string[];
  /** The approved template's text, for the inbox. */
  text: string;
  dueAt: number;
  /** After this it is skipped. */
  until: number;
}

// The texts approved by Meta, word for word: a change here needs a new template there.
const DIRECTIONS =
  "Check-in is from 3 PM. Here's how to find us:\nhttps://maps.app.goo.gl/9zerxQJ4aBhSL2n48\nWe are in Beyin, Western Region, about 90 km west of Takoradi. From Accra it is usually five to seven hours by road.\n\nWhat time do you expect to arrive?";
const BREAKFAST = "Hi {{1}}, welcome to Aracuya. What time would you like breakfast tomorrow, and is there anything you can't eat?";
export const TEMPLATES: Record<string, string> = {
  stay_booked: "You're booked, {{1}}. {{2}}, {{3}}. Check-in is from 3 PM. We'll send directions the day before.",
  stay_tomorrow: `Hi {{1}}, see you tomorrow at Aracuya. ${DIRECTIONS}`,
  stay_today: `Hi {{1}}, see you today at Aracuya. ${DIRECTIONS}`,
  stay_breakfast: BREAKFAST,
  stay_breakfast_checkout: `${BREAKFAST} Checkout is tomorrow by 11 AM.`,
  stay_breakfast_next: "Hi {{1}}, what time would you like breakfast tomorrow?",
  stay_breakfast_next_checkout: "Hi {{1}}, what time would you like breakfast tomorrow? Checkout is by 11 AM.",
  stay_checkout: "Hi {{1}}, checkout is tomorrow by 11 AM. Do you need anything before you go?",
  stay_thanks:
    "Thank you for staying at Aracuya, {{1}}. If you have a minute, a Google review really helps us: https://search.google.com/local/writereview?placeid=ChIJCY6UrQED6A8RSBJULgik0ko\n\nIs there anything we could have done better?",
};

/** Every message of a stay, in sending order. */
export function stayMessages({ booking: b, rooms }: Pick<GuestStay, "booking" | "rooms">): StayMessage[] {
  const at = (date: string, hour: number) => Date.parse(`${date}T00:00:00Z`) + hour * HOUR;
  const paidAt = Date.parse(b.paid_at ?? b.created_at);
  const name = greetingName(b.guest_name);

  const message = (slot: StaySlot, template: string, dueAt: number, params: string[], lastDay?: string): StayMessage => ({
    slot,
    template,
    params,
    text: TEMPLATES[template].replace(/\{\{(\d)\}\}/g, (_, n) => params[Number(n) - 1]),
    dueAt,
    // A text that says "tomorrow" is wrong once its own day is over.
    until: Math.min(dueAt + LATE_MS, lastDay ? at(lastDay, 24) - 1 : Infinity),
  });

  const eve = addDays(b.check_in, -1);
  const paidOnArrivalDay = new Date(paidAt).toISOString().slice(0, 10) === b.check_in;
  const lastEvening = addDays(b.check_out, -1);
  const oneNight = lastEvening <= b.check_in;
  // Every later evening, until they said "same time every morning" or gave the next morning's time.
  const asksFor = (morning: string) => !b.breakfast_daily_time && b.breakfast_date !== morning;
  const evenings: string[] = [];
  for (let day = addDays(b.check_in, 1); day < lastEvening; day = addDays(day, 1)) evenings.push(day);
  return [
    message("booked", "stay_booked", paidAt, [name, rooms, stayDates(b.check_in, b.check_out)]),
    paidOnArrivalDay
      ? message("tomorrow", "stay_today", paidAt, [name], b.check_in)
      : message("tomorrow", "stay_tomorrow", Math.max(at(eve, 10), paidAt), [name], eve),
    message("breakfast", oneNight ? "stay_breakfast_checkout" : "stay_breakfast", at(b.check_in, 18), [name], b.check_in),
    ...evenings.filter((day) => asksFor(addDays(day, 1))).map((day) => message(`breakfast_${addDays(day, 1)}`, "stay_breakfast_next", at(day, 18), [name], day)),
    // One message on the last evening: the same slot with or without the question, so never both.
    ...(oneNight ? [] : [message("checkout", asksFor(b.check_out) ? "stay_breakfast_next_checkout" : "stay_checkout", at(lastEvening, 18), [name], lastEvening)]),
    message("thanks", "stay_thanks", at(addDays(b.check_out, 1), 11), [name]),
  ];
}
