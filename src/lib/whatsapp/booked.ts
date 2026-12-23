// "Mark as booked" from the WhatsApp inbox: one POST to aracuya.com's Booked endpoint,
// which writes the calendar event (closing the night) and sends the Meta Purchase.
// Abeiku writes no bookings row itself: the calendar sync imports the site's event
// (source aracuya_web, external_ref = booking_ref), so the booking is one row and one alert.
// The contract is aracuya.com's (its src/app/api/booked/README.md); what Abeiku sends and
// reads of it: docs/whatsapp-booked-contract.md. Server-only.

import { createHash } from "node:crypto";
import { BOOKED_CURRENCIES, SITE_ROOMS } from "./site-ref";

export interface BookedPayload {
  booking_ref: string;
  guest_name: string;
  phone: string;
  check_in: string;
  check_out: string;
  /** 1 (1 Room), 2 (2 Rooms) or 3 (Entire House). */
  room: number;
  guests: number;
  amount: number;
  currency: string;
  site_ref: string | null;
  booked_at: string;
}

/** A booking as the site holds it (its 200 answer; it doesn't return the guest count). */
export interface SiteBooking {
  check_in: string;
  check_out: string;
  /** The site's label: "1 Room", "2 Rooms", "Entire House". */
  room: string;
  amount: number;
  currency: string;
}

export type BookedResult =
  /** `same` is false when that ref was booked before with other values: nothing was changed. */
  | { status: "booked"; booking: SiteBooking; same: boolean }
  /** 409 dates_taken: someone else has those nights. */
  | { status: "taken" }
  /** 409 ref_undone: this booking was made, then undone on the site's Booked page. It needs a new ref. */
  | { status: "undone" }
  /** 400: the site's own sentence about the field it refuses. */
  | { status: "refused"; error: string }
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
 * `again` counts bookings of these dates that were undone on the site: each needs a new ref.
 */
export function bookingRef(conversationId: string, checkIn: string, checkOut: string, again = 0): string {
  const hash = createHash("sha256")
    .update(`${conversationId}|${checkIn}|${checkOut}${again ? `|${again}` : ""}`)
    .digest("hex");
  return `WA-${hash.slice(0, 10).toUpperCase()}`;
}

const isDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** The body for the site from what the manager entered, or the sentence to show them. Limits are the site's. */
export function buildBooked(
  form: Record<string, unknown>,
  thread: { conversationId: string; phone: string; guestName?: string | null; siteRef?: string | null },
  now: Date = new Date()
): { payload: BookedPayload } | { error: string } {
  const { check_in, check_out, currency } = form;
  const room = (SITE_ROOMS as readonly unknown[]).indexOf(form.room) + 1;
  const guests = Number(form.guests);
  const amount = Number(form.amount);
  const again = form.again == null ? 0 : Number(form.again);
  if (!isDate(check_in) || !isDate(check_out)) return { error: "Enter the check-in and check-out dates." };
  // Ghana time is UTC.
  if (check_in < now.toISOString().slice(0, 10)) return { error: "Check-in can't be in the past." };
  if (check_out <= check_in) return { error: "Check-out must be after check-in." };
  if (Date.parse(check_out) - Date.parse(check_in) > 30 * 86_400_000) return { error: "A booking can be 30 nights at most." };
  if (!room) return { error: "Choose the room." };
  if (!Number.isInteger(guests) || guests < 1 || guests > 20) return { error: "Enter the number of guests, 1 to 20." };
  if (form.amount === "" || form.amount == null || !Number.isFinite(amount) || amount <= 0) {
    return { error: "Enter the amount the guest paid." };
  }
  if (!(BOOKED_CURRENCIES as readonly unknown[]).includes(currency)) return { error: "Choose the currency." };
  if (!Number.isInteger(again) || again < 0 || again > 20) return { error: "That didn't work. Please try again." };

  const name = thread.guestName?.trim().slice(0, 100) ?? "";
  return {
    payload: {
      booking_ref: bookingRef(thread.conversationId, check_in, check_out, again),
      guest_name: name.length >= 2 ? name : "WhatsApp guest", // the site wants 2 to 100 characters
      phone: `+${thread.phone.replace(/\D/g, "")}`,
      check_in,
      check_out,
      room,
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
    const b = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    if (res.ok) {
      // Show only what the site holds: a ref it already knows (repeat) keeps its first values.
      const amount = Number(b.amount);
      if (typeof b.room_label !== "string" || typeof b.currency !== "string" || !(amount > 0)) {
        console.error("[wa-booked] site answered 2xx without the booking");
        return { status: "failed" };
      }
      const booking = {
        check_in: isDate(b.check_in) ? b.check_in : payload.check_in,
        check_out: isDate(b.check_out) ? b.check_out : payload.check_out,
        room: b.room_label,
        amount,
        currency: b.currency,
      };
      const changed = b.room !== payload.room || amount !== payload.amount || b.currency !== payload.currency;
      return { status: "booked", booking, same: !(b.repeat === true && changed) };
    }
    if (res.status === 409) return b.code === "ref_undone" ? { status: "undone" } : { status: "taken" };
    if (res.status === 400 && typeof b.error === "string" && b.error.trim()) {
      return { status: "refused", error: b.error.trim().slice(0, 200) };
    }
    console.error("[wa-booked] site answered", res.status); // status only: no guest data in logs
    return { status: "failed" };
  } catch (err) {
    console.error("[wa-booked] site not reached:", (err as Error)?.name ?? "error");
    return { status: "failed" };
  }
}
