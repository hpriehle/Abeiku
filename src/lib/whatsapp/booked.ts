// "Mark as booked" from the WhatsApp inbox: one POST to aracuya.com, which writes the
// calendar event (closing the night) and sends the Meta Purchase. Abeiku writes no
// bookings row itself: the calendar sync imports the site's event (source aracuya_web,
// external_ref = booking_ref), so the booking is one row and one alert.
// Contract: docs/whatsapp-booked-contract.md. Server-only.

import { createHash } from "node:crypto";
import { BOOKED_CURRENCIES, SITE_ROOMS } from "./site-ref";

export interface BookedPayload {
  booking_ref: string;
  guest_name: string;
  phone: string;
  check_in: string;
  check_out: string;
  room: string;
  guests: number;
  amount: number;
  currency: string;
  site_ref: string | null;
  booked_at: string;
}

/** A booking as the site holds it (its 200 answer). */
export interface SiteBooking {
  check_in: string;
  check_out: string;
  room: string;
  guests: number;
  amount: number;
  currency: string;
}

export type BookedResult =
  /** `booking` is what the site holds. `same` is false when that ref was already booked with other values: nothing was changed. */
  | { status: "booked"; booking: SiteBooking; same: boolean }
  /** The site answered 409: someone else has those nights. */
  | { status: "taken" }
  | { status: "failed" };

/** Where to send bookings, or null while it isn't switched on. */
export function bookedConfig(env: Record<string, string | undefined> = process.env) {
  const url = env.ARACUYA_BOOKED_URL?.trim();
  const secret = env.ARACUYA_BOOKED_SECRET?.trim();
  return url && secret ? { url, secret } : null;
}

/**
 * The same thread and dates always give the same ref, so a retry (after a timeout, a
 * double tap, a second manager) can never become a second booking on the site.
 */
export function bookingRef(conversationId: string, checkIn: string, checkOut: string): string {
  const hash = createHash("sha256").update(`${conversationId}|${checkIn}|${checkOut}`).digest("hex");
  return `WA-${hash.slice(0, 10).toUpperCase()}`;
}

const isDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** The body for the site from what the manager entered, or the sentence to show them. */
export function buildBooked(
  form: Record<string, unknown>,
  thread: { conversationId: string; phone: string; guestName?: string | null; siteRef?: string | null },
  now: Date = new Date()
): { payload: BookedPayload } | { error: string } {
  const { check_in, check_out, room, currency } = form;
  const guests = Number(form.guests);
  const amount = Number(form.amount);
  if (!isDate(check_in) || !isDate(check_out)) return { error: "Enter the check-in and check-out dates." };
  if (check_out <= check_in) return { error: "Check-out must be after check-in." };
  if (!(SITE_ROOMS as readonly unknown[]).includes(room)) return { error: "Choose the room." };
  if (!Number.isInteger(guests) || guests < 1 || guests > 50) return { error: "Enter the number of guests." };
  if (form.amount === "" || form.amount == null || !Number.isFinite(amount) || amount <= 0) {
    return { error: "Enter the amount the guest paid." };
  }
  if (!(BOOKED_CURRENCIES as readonly unknown[]).includes(currency)) return { error: "Choose the currency." };

  return {
    payload: {
      booking_ref: bookingRef(thread.conversationId, check_in, check_out),
      guest_name: thread.guestName?.trim().slice(0, 200) || "WhatsApp guest",
      phone: `+${thread.phone.replace(/\D/g, "")}`,
      check_in,
      check_out,
      room: room as string,
      guests,
      amount: Math.round(amount * 100) / 100,
      currency: currency as string,
      site_ref: thread.siteRef || null,
      booked_at: now.toISOString(),
    },
  };
}

/** One POST, no automatic retry: the manager retries, with the same booking_ref. Never throws. */
export async function sendBooked(
  payload: BookedPayload,
  config: { url: string; secret: string },
  fetchImpl: typeof fetch = fetch
): Promise<BookedResult> {
  try {
    const res = await fetchImpl(config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.secret}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      // Show only what the site holds: a ref it already knows keeps its first values.
      const b = ((await res.json().catch(() => null)) as { booking?: Partial<SiteBooking> } | null)?.booking;
      const guests = Number(b?.guests);
      const amount = Number(b?.amount);
      if (!b || typeof b.room !== "string" || typeof b.currency !== "string" || !(guests >= 1) || !(amount > 0)) {
        console.error("[wa-booked] site answered 2xx without the booking");
        return { status: "failed" };
      }
      const booking = { check_in: payload.check_in, check_out: payload.check_out, room: b.room, guests, amount, currency: b.currency };
      const same = b.room === payload.room && guests === payload.guests && amount === payload.amount && b.currency === payload.currency;
      return { status: "booked", booking, same };
    }
    if (res.status === 409) return { status: "taken" };
    console.error("[wa-booked] site answered", res.status); // status only: no guest data in logs
    return { status: "failed" };
  } catch (err) {
    console.error("[wa-booked] site not reached:", (err as Error)?.name ?? "error");
    return { status: "failed" };
  }
}
