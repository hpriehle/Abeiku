// The hotel's payments, from the three tables that can hold one:
//   payments          taken through Abeiku (Paystack, MoMo)
//   bookings          paid elsewhere: the hotel website, "Mark as booked", marked paid by hand
//   referral_bookings partner bookings the website reported; usually also a bookings row
// Each payment is listed once.

export interface PaymentRow {
  id: string;
  booking_id: string;
  provider: string;
  payment_channel?: string | null;
  hotel_amount: number | string;
  platform_fee: number | string;
  currency: string;
  status: "pending" | "completed" | "failed" | "refunded";
  disbursement_status: string | null;
  created_at: string;
  booking: PaidBookingRow | null;
}

export interface PaidBookingRow {
  id: string;
  external_ref?: string | null;
  guest_name: string | null;
  check_in: string | null;
  check_out: string | null;
  total_price: number | string | null;
  currency: string;
  payment_status: string;
  payment_provider: string | null;
  booking_status: string;
  paid_at?: string | null;
  created_at: string;
}

export interface ReferralPaymentRow {
  id: string;
  booking_ref: string;
  check_in: string | null;
  check_out: string | null;
  total_ghs: number | string | null;
  room_total_usd: number | string | null;
  amount_paid: number | string | null;
  currency: string | null;
  paid_at: string | null;
  status: "paid" | "refunded" | "cancelled";
  created_at: string;
}

export type LedgerStatus = "completed" | "pending" | "failed" | "refunded" | "cancelled";

export interface HotelPayment {
  id: string;
  guest_name: string;
  /** What the hotel gets, after Abeiku's fee. Null when it was never recorded. */
  amount: number | null;
  currency: string;
  method: string;
  /** When it was paid, or when Abeiku first saw it if `date_exact` is false. */
  date: string;
  date_exact: boolean;
  check_in: string | null;
  check_out: string | null;
  stay_cancelled: boolean;
  status: LedgerStatus;
  /** Null when the payment did not go through Abeiku: no fee and no payout. */
  via_abeiku: { fee: number; payout: string | null } | null;
}

const BOOKING_STATUS: Record<string, LedgerStatus> = { paid: "completed", refunded: "refunded", pending: "pending" };

const BOOKING_METHOD: Record<string, string> = {
  stripe: "Card (Stripe)",
  momo: "MTN MoMo",
  paystack: "Paystack",
  manual: "Paid to the hotel",
};

/** 0 and null both mean the amount was never recorded: imports store 0 when it is unknown. */
function knownAmount(v: number | string | null | undefined): number | null {
  return Number(v) > 0 ? Number(v) : null;
}

function paymentMethod(p: PaymentRow): string {
  if (p.provider === "momo") return "MTN MoMo";
  if (p.payment_channel === "mobile_money") return "MoMo (Paystack)";
  if (p.payment_channel === "card") return "Card (Paystack)";
  return BOOKING_METHOD[p.provider] ?? p.provider;
}

export function mergePayments(input: {
  payments: PaymentRow[];
  bookings: PaidBookingRow[];
  referrals: ReferralPaymentRow[];
}): HotelPayment[] {
  const out: HotelPayment[] = [];
  const settled = new Set(
    input.payments.filter((p) => p.status === "completed" || p.status === "refunded").map((p) => p.booking_id)
  );
  const open = new Set(input.payments.filter((p) => p.status === "pending").map((p) => p.booking_id));
  const referralByRef = new Map(input.referrals.map((r) => [r.booking_ref, r]));

  for (const p of input.payments) {
    const b = p.booking;
    // An unfinished attempt on a booking that was paid another way is no longer awaited.
    if (p.status === "pending" && b && (b.payment_status === "paid" || b.payment_status === "refunded")) continue;
    out.push({
      id: p.id,
      guest_name: b?.guest_name || "Unknown guest",
      amount: knownAmount(p.hotel_amount),
      currency: p.currency,
      method: paymentMethod(p),
      date: p.created_at,
      date_exact: false,
      check_in: b?.check_in ?? null,
      check_out: b?.check_out ?? null,
      stay_cancelled: b?.booking_status === "cancelled",
      // Cancelling a paid booking marks only the booking as refunded.
      status: p.status === "completed" && b?.payment_status === "refunded" ? "refunded" : p.status,
      via_abeiku: { fee: Number(p.platform_fee) || 0, payout: p.disbursement_status },
    });
  }

  const listedRefs = new Set<string>();
  for (const b of input.bookings) {
    if (b.external_ref) listedRefs.add(b.external_ref);
    const status = BOOKING_STATUS[b.payment_status];
    if (!status || settled.has(b.id) || (status === "pending" && open.has(b.id))) continue;
    const referral = b.external_ref ? referralByRef.get(b.external_ref) : undefined;
    out.push({
      id: b.id,
      guest_name: b.guest_name || "Unknown guest",
      amount: knownAmount(b.total_price),
      currency: b.currency,
      method: b.payment_provider ? BOOKING_METHOD[b.payment_provider] ?? b.payment_provider : "Not recorded",
      date: b.paid_at ?? b.created_at,
      date_exact: Boolean(b.paid_at),
      check_in: b.check_in,
      check_out: b.check_out,
      stay_cancelled: b.booking_status === "cancelled",
      status: referral?.status === "refunded" ? "refunded" : status,
      via_abeiku: null,
    });
  }

  for (const r of input.referrals) {
    if (listedRefs.has(r.booking_ref)) continue;
    const ghs = knownAmount(r.total_ghs);
    const paid = knownAmount(r.amount_paid);
    out.push({
      id: r.id,
      guest_name: `Partner booking ${r.booking_ref}`,
      amount: ghs ?? paid ?? knownAmount(r.room_total_usd),
      currency: ghs != null ? "GHS" : paid != null && r.currency ? r.currency.toUpperCase() : "USD",
      method: "Hotel website",
      date: r.paid_at ?? r.created_at,
      date_exact: Boolean(r.paid_at),
      check_in: r.check_in,
      check_out: r.check_out,
      stay_cancelled: r.status !== "paid",
      status: r.status === "paid" ? "completed" : r.status,
      via_abeiku: null,
    });
  }

  return out.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

export interface PaymentTotals {
  /** Money received per currency, e.g. { GHS: 1400 }. */
  received: Record<string, number>;
  completed: number;
  /** Received payments whose amount was never recorded, so missing from `received`. */
  without_amount: number;
  pending: number;
  /** Refunded, cancelled or failed: listed, never counted as received. */
  not_counted: number;
  /** Null when no payment went through Abeiku. */
  fees: Record<string, number> | null;
}

export function paymentTotals(payments: HotelPayment[]): PaymentTotals {
  const t: PaymentTotals = { received: {}, completed: 0, without_amount: 0, pending: 0, not_counted: 0, fees: null };
  const add = (sums: Record<string, number>, currency: string, n: number) => {
    sums[currency] = Math.round(((sums[currency] ?? 0) + n) * 100) / 100;
  };
  for (const p of payments) {
    if (p.via_abeiku) t.fees ??= {};
    if (p.status === "pending") t.pending++;
    else if (p.status !== "completed") t.not_counted++;
    else {
      t.completed++;
      if (p.amount == null) t.without_amount++;
      else add(t.received, p.currency, p.amount);
      if (p.via_abeiku) add(t.fees!, p.currency, p.via_abeiku.fee);
    }
  }
  return t;
}
