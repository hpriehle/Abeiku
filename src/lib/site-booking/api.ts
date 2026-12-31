// The four booking calls of aracuya.com for the bot (contract: aracuya docs/bot-api.md). The site
// decides prices, free dates, holds and what a payment did; nothing here works any of that out.

import type { Hotel } from "@/lib/db";

export type SiteStatus = "hold" | "confirmed" | "expired" | "released" | "paid_not_confirmed";
export type PayMethod = "momo" | "card";

export interface Tier {
  rooms: number;
  label: string;
  nightlyGhs: number;
  totalGhs: number;
}

export interface HoldRequest {
  rooms: number;
  checkIn: string;
  checkOut: string;
  name: string;
  phone: string;
  guests: number;
  method: PayMethod;
}

export interface HoldReply {
  bookingId: string;
  totalGhs: number;
  payUrl: string;
  currency: string;
  amount: number;
  expiresAt: string;
}

/** `code` is the contract's error code; "down" = no usable answer at all. */
export type SiteFailure = { ok: false; code: string; status?: SiteStatus; bookingId?: string };
export type SiteAnswer<T> = ({ ok: true } & T) | SiteFailure;

const TIMEOUT_MS = 9_000;
const RETRY_AFTER_MS = 1_500;
/** The same key may be sent again after these: the first call may still have made the hold. */
const TRY_AGAIN = ["down", "upstream", "in_progress"];

/** The site calls are for aracuya only, and only once both settings are there. */
export function siteBookingOn(hotel: Pick<Hotel, "slug">): boolean {
  return hotel.slug === "aracuya" && !!process.env.ARACUYA_BOT_URL && !!process.env.BOT_API_SECRET;
}

type Json = Record<string, unknown>;

async function call(path: string, body?: object): Promise<SiteAnswer<{ data: Json }>> {
  const name = path.split("?")[0];
  try {
    const res = await fetch(`${process.env.ARACUYA_BOT_URL!.replace(/\/$/, "")}/api/bot/${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${process.env.BOT_API_SECRET}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json()) as Json;
    if (res.ok) return { ok: true, data };
    // `error` can repeat what the guest typed: only the code goes to the log.
    console.error(`[site-booking] ${name}: ${res.status} ${data.code}`);
    return {
      ok: false,
      code: typeof data.code === "string" ? data.code : "down",
      status: data.status as SiteStatus | undefined,
      bookingId: typeof data.bookingId === "string" ? data.bookingId : undefined,
    };
  } catch (err) {
    console.error(`[site-booking] ${name}: no answer (${(err as Error)?.name})`);
    return { ok: false, code: "down" };
  }
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** The options free for the whole stay. An empty list = sold out. */
export async function siteAvailability(checkIn: string, checkOut: string): Promise<SiteAnswer<{ tiers: Tier[] }>> {
  const res = await call(`availability?${new URLSearchParams({ checkIn, checkOut })}`);
  if (!res.ok) return res;
  if (!Array.isArray(res.data.tiers)) return { ok: false, code: "down" };
  const tiers = (res.data.tiers as (Tier & { available: boolean })[])
    .filter((t) => t.available === true && positive(t.rooms) && positive(t.totalGhs) && positive(t.nightlyGhs) && !!t.label)
    .map(({ rooms, label, nightlyGhs, totalGhs }) => ({ rooms, label, nightlyGhs, totalGhs }));
  return { ok: true, tiers };
}

/** Holds the dates. Sends the same key a second time when the first try gave no clear answer, and waits for one that is still busy (a double tap). */
export async function siteHold(key: string, request: HoldRequest): Promise<SiteAnswer<{ hold: HoldReply }>> {
  const send = () => call("hold", { idempotency_key: key, ...request });
  let res = await send();
  for (let tries = 1; !res.ok && TRY_AGAIN.includes(res.code) && tries <= (res.code === "in_progress" ? 5 : 1); tries++) {
    await new Promise((r) => setTimeout(r, RETRY_AFTER_MS));
    res = await send();
  }
  if (!res.ok) return res;
  const h = res.data as unknown as HoldReply;
  const usable = /^https:\/\//.test(h.payUrl) && positive(h.amount) && !!h.currency && /^[\w-]+$/.test(h.bookingId) && !Number.isNaN(Date.parse(h.expiresAt));
  if (!usable) {
    console.error("[site-booking] hold: the answer is missing fields");
    return { ok: false, code: "down" };
  }
  return { ok: true, hold: h };
}

const statusReply = (res: SiteAnswer<{ data: Json }>): SiteAnswer<{ status: SiteStatus }> =>
  // Google forgets a deleted hold after some weeks: gone is over.
  !res.ok ? (res.code === "not_found" ? { ok: true, status: "expired" } : res) : { ok: true, status: res.data.status as SiteStatus };

export const siteCancel = async (bookingId: string) => statusReply(await call("cancel", { bookingId }));
export const siteStatus = async (bookingId: string) => statusReply(await call(`status?${new URLSearchParams({ bookingId })}`));
