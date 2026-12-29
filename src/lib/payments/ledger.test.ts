import { describe, expect, it } from "vitest";
import { mergePayments, paymentTotals, type PaidBookingRow, type PaymentRow, type ReferralPaymentRow } from "./ledger";

const booking = (o: Partial<PaidBookingRow> = {}): PaidBookingRow => ({
  id: "b1", external_ref: "ARC-1", guest_name: "Ama Test", check_in: "2026-12-23", check_out: "2026-12-25",
  total_price: 1400, currency: "GHS", payment_status: "paid", payment_provider: "stripe", booking_status: "confirmed",
  paid_at: "2026-12-16T10:00:00Z", created_at: "2026-12-16T10:00:05Z", ...o,
});
const payment = (o: Partial<PaymentRow> = {}): PaymentRow => ({
  id: "p1", booking_id: "b1", provider: "paystack", payment_channel: "card", hotel_amount: 680, platform_fee: 20,
  currency: "GHS", status: "completed", disbursement_status: "completed", created_at: "2026-12-10T10:00:00Z",
  booking: booking({ external_ref: null, paid_at: null, payment_provider: "paystack" }), ...o,
});
const referral = (o: Partial<ReferralPaymentRow> = {}): ReferralPaymentRow => ({
  id: "r1", booking_ref: "ARC-1", check_in: "2026-12-23", check_out: "2026-12-25", total_ghs: 1400, room_total_usd: 120,
  amount_paid: 120, currency: "USD", paid_at: "2026-12-16T10:00:00Z", status: "paid", created_at: "2026-12-16T10:00:00Z", ...o,
});
const merge = (i: Partial<Parameters<typeof mergePayments>[0]>) =>
  mergePayments({ payments: [], bookings: [], referrals: [], ...i });

describe("mergePayments", () => {
  it("Aracuya today: the website payment shows and counts; test refunds do not", () => {
    const list = merge({
      bookings: [booking()],
      referrals: [
        referral({ id: "r2", booking_ref: "T-1", status: "refunded" }),
        referral({ id: "r3", booking_ref: "T-2", status: "refunded" }),
        referral({ id: "r4", booking_ref: "T-3", status: "cancelled" }),
      ],
    });
    expect(list).toHaveLength(4);
    expect(list.find((p) => p.id === "b1")).toMatchObject({
      guest_name: "Ama Test", amount: 1400, currency: "GHS", method: "Card (Stripe)",
      date: "2026-12-16T10:00:00Z", date_exact: true, status: "completed", via_abeiku: null,
    });
    expect(paymentTotals(list)).toEqual({
      received: { GHS: 1400 }, completed: 1, without_amount: 0, pending: 0, not_counted: 3, fees: null,
    });
  });

  it("one payment in all three tables is listed once", () => {
    const b = booking();
    expect(merge({ payments: [payment({ booking: b })], bookings: [b] }).map((p) => p.id)).toEqual(["p1"]);
    expect(merge({ bookings: [b], referrals: [referral()] }).map((p) => p.id)).toEqual(["b1"]);
    expect(merge({ payments: [payment({ booking: b })], bookings: [b], referrals: [referral()] })).toHaveLength(1);
  });

  it("a partner booking with no bookings row is still listed", () => {
    expect(merge({ referrals: [referral()] })[0]).toMatchObject({ amount: 1400, currency: "GHS", status: "completed" });
    expect(merge({ referrals: [referral({ total_ghs: null, currency: "usd" })] })[0]).toMatchObject({ amount: 120, currency: "USD" });
  });

  it("a refund recorded on only one side still counts as refunded", () => {
    const refunded = booking({ payment_status: "refunded", booking_status: "cancelled" });
    for (const list of [
      merge({ payments: [payment({ booking: refunded })], bookings: [refunded] }),
      merge({ bookings: [booking()], referrals: [referral({ status: "refunded" })] }),
    ]) {
      expect(list).toHaveLength(1);
      expect(list[0].status).toBe("refunded");
      expect(paymentTotals(list).received).toEqual({});
    }
  });

  it("booking marked paid by hand replaces its unfinished attempt, and keeps a failed one", () => {
    const b = booking({ payment_provider: null });
    const list = merge({
      payments: [payment({ status: "pending", booking: b }), payment({ id: "p2", status: "failed", booking: b })],
      bookings: [b],
    });
    expect(list.map((p) => [p.id, p.status])).toEqual([["b1", "completed"], ["p2", "failed"]]);
    expect(list[0].method).toBe("Not recorded");
  });

  it("a pending booking and its pending attempt are one row", () => {
    const b = booking({ payment_status: "pending" });
    expect(merge({ payments: [payment({ status: "pending", booking: b })], bookings: [b] })).toHaveLength(1);
    expect(paymentTotals(merge({ bookings: [b] }))).toMatchObject({ pending: 1, completed: 0 });
  });

  it("WhatsApp booking: unknown payment date and amount are said, not made up", () => {
    const list = merge({ bookings: [booking({ payment_provider: "manual", paid_at: null, total_price: 0 })] });
    expect(list[0]).toMatchObject({ method: "Paid to the hotel", amount: null, date_exact: false });
    expect(paymentTotals(list)).toMatchObject({ completed: 1, without_amount: 1, received: {} });
  });

  it("a cancelled stay that was not refunded is still money received", () => {
    const list = merge({ bookings: [booking({ booking_status: "cancelled" })] });
    expect(list[0].stay_cancelled).toBe(true);
    expect(paymentTotals(list).received).toEqual({ GHS: 1400 });
  });

  it("totals keep currencies apart, and fees show only for payments through Abeiku", () => {
    const list = merge({
      payments: [payment({ booking_id: "b9", hotel_amount: "680.50" })],
      bookings: [booking(), booking({ id: "b2", external_ref: "ARC-2", currency: "USD", total_price: 100 })],
    });
    expect(paymentTotals(list)).toMatchObject({ received: { GHS: 2080.5, USD: 100 }, fees: { GHS: 20 } });
  });
});
