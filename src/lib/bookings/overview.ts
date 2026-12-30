// What the dashboard numbers and the bookings list show, worked out from the stored rows.
// Imported bookings are never marked checked in or out, so where a stay is comes from its dates.

import { groupStays, isCalendarBlock, sourceOf, type CalendarBookingRow, type Stay } from "./calendar-view";

/** Real stays only: no calendar blocks. One-night imported entries are joined, as on the calendar. */
export function bookingStays(rows: CalendarBookingRow[]): Stay[] {
  const real = rows.filter((r) => !isCalendarBlock(r));
  // Bookings made in Abeiku are managed one by one, so each keeps its own line.
  return [
    ...groupStays(real.filter((r) => sourceOf(r).imported)),
    ...real.filter((r) => !sourceOf(r).imported).flatMap((r) => groupStays([r])),
  ];
}

/** Next arrival first, then stays that already started (latest first), then cancelled ones. */
export function sortByArrival(stays: Stay[], today: string): Stay[] {
  const rank = (s: Stay) => (s.cancelled ? 2 : s.check_in >= today ? 0 : 1);
  return [...stays].sort((a, b) => {
    const byDate = a.check_in.localeCompare(b.check_in) || a.id.localeCompare(b.id);
    return rank(a) - rank(b) || (rank(a) === 0 ? byDate : -byDate);
  });
}

export interface StayCounts {
  total: number;
  upcoming: number;
  inHouse: number;
  past: number;
}

/** Cancelled stays are not counted. */
export function countStays(stays: Stay[], today: string): StayCounts {
  const counts: StayCounts = { total: 0, upcoming: 0, inHouse: 0, past: 0 };
  for (const s of stays) {
    if (s.cancelled) continue;
    const status = s.rows[0].booking_status;
    counts.total++;
    if (status === "checked_out" || s.check_out <= today) counts.past++;
    else if (status === "checked_in" || s.check_in <= today) counts.inHouse++;
    else counts.upcoming++;
  }
  return counts;
}

export interface Revenue {
  /** One entry per currency; never empty. */
  lines: { currency: string; paid: number; unpaid: number }[];
  /** Some of it comes from bookings made in Abeiku (WhatsApp), not the website. */
  includesWhatsApp: boolean;
}

/** Only bookings whose price we know (website, and Abeiku's own); cancelled and refunded left out. */
export function bookingRevenue(rows: CalendarBookingRow[], hotelCurrency: string): Revenue {
  const sums = new Map<string, { paid: number; unpaid: number }>();
  let includesWhatsApp = false;
  for (const r of rows) {
    const source = sourceOf(r);
    const amount = Number(r.total_price) || 0;
    if (!amount || r.booking_status === "cancelled" || r.payment_status === "refunded") continue;
    if (source.imported && source.kind !== "website" && source.kind !== "momo") continue;
    if (!source.imported) includesWhatsApp = true;
    const currency = r.currency || hotelCurrency;
    const sum = sums.get(currency) ?? { paid: 0, unpaid: 0 };
    sum[r.payment_status === "paid" ? "paid" : "unpaid"] += amount;
    sums.set(currency, sum);
  }
  if (!sums.size) sums.set(hotelCurrency, { paid: 0, unpaid: 0 });
  const lines = [...sums].map(([currency, s]) => ({ currency, ...s })).sort((a, b) => a.currency.localeCompare(b.currency));
  return { lines, includesWhatsApp };
}
