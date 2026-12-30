import { describe, it, expect } from "vitest";
import { toCalendarRow } from "./calendar-view";
import { bookingRevenue, bookingStays, countStays, sortByArrival } from "./overview";

const TODAY = "2026-12-29";
const row = (id: string, check_in: string, check_out: string, extra: Record<string, unknown> = {}) =>
  toCalendarRow({ id, guest_name: `Guest ${id}`, source: "airbnb", check_in, check_out, currency: "GHS", ...extra });

describe("bookingStays", () => {
  it("hides calendar blocks and joins imported one-night entries", () => {
    const stays = bookingStays([
      row("block", "2027-01-01", "2027-01-02", { guest_name: "Airbnb (Not available)" }),
      row("g1", "2027-01-01", "2027-01-02", { source: "google_calendar", guest_name: "Ama" }),
      row("g2", "2027-01-02", "2027-01-03", { source: "google_calendar", guest_name: "Ama" }),
    ]);
    expect(stays.map((s) => [s.id, s.check_out])).toEqual([["g1", "2027-01-03"]]);
  });

  it("keeps bookings made in Abeiku apart, so each can be managed", () => {
    const own = { source: null, guest_name: "Kofi" };
    expect(bookingStays([row("w1", "2027-01-01", "2027-01-02", own), row("w2", "2027-01-02", "2027-01-03", own)])).toHaveLength(2);
  });
});

it("sorts next arrival first, then started stays, then cancelled", () => {
  const stays = bookingStays([
    row("old", "2026-10-01", "2026-10-03"),
    row("later", "2027-02-01", "2027-02-03"),
    row("cancelled", "2026-12-30", "2026-12-31", { booking_status: "cancelled" }),
    row("inhouse", "2026-12-27", "2027-01-02"),
    row("today", TODAY, "2026-12-31"),
  ]);
  expect(sortByArrival(stays, TODAY).map((s) => s.id)).toEqual(["today", "later", "inhouse", "old", "cancelled"]);
});

it("counts upcoming, in-house and past from the dates, without cancelled stays", () => {
  const stays = bookingStays([
    row("past", "2026-12-01", "2026-12-03"),
    row("leaves-today", "2026-12-27", TODAY),
    row("arrives-today", TODAY, "2026-12-30"),
    row("next", "2026-12-30", "2026-12-31"),
    row("left-early", "2026-12-27", "2027-01-05", { source: "whatsapp", booking_status: "checked_out" }),
    row("cancelled", "2027-01-01", "2027-01-02", { booking_status: "cancelled" }),
  ]);
  expect(countStays(stays, TODAY)).toEqual({ total: 5, upcoming: 1, inHouse: 1, past: 3 });
});

describe("bookingRevenue", () => {
  const web = (id: string, total_price: number, extra: Record<string, unknown> = {}) =>
    row(id, "2027-01-01", "2027-01-02", { source: "aracuya_web", payment_status: "paid", total_price, ...extra });

  it("has one line per currency, without cancelled or refunded bookings", () => {
    const rows = [
      web("a", 1400),
      web("b", 300, { payment_status: "unpaid" }),
      web("c", 700, { payment_status: "refunded" }),
      web("d", 900, { booking_status: "cancelled" }),
      web("e", 120, { currency: "USD" }),
      row("f", "2027-01-01", "2027-01-02"),
    ];
    expect(bookingRevenue(rows, "GHS")).toEqual({
      lines: [
        { currency: "GHS", paid: 1400, unpaid: 300 },
        { currency: "USD", paid: 120, unpaid: 0 },
      ],
      includesWhatsApp: false,
    });
  });

  it("says when WhatsApp bookings are part of it, and shows 0 when there are none", () => {
    expect(bookingRevenue([web("a", 100, { source: null })], "GHS").includesWhatsApp).toBe(true);
    expect(bookingRevenue([], "GHS").lines).toEqual([{ currency: "GHS", paid: 0, unpaid: 0 }]);
  });
});
