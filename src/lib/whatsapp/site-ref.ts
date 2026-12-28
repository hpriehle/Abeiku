// What a guest's WhatsApp message from aracuya.com says. The site prefills two texts
// (aracuya: src/lib/booking/whatsapp.ts whatsappBookingText, and BookingWidget's
// getWhatsAppUrl); both may end in "Ref: <ad source>" (whatsappAdRef). Pure: also used
// by the inbox in the browser.

/** Room choices exactly as aracuya.com names them (its src/data/rooms.ts). */
export const SITE_ROOMS = ["1 Room", "2 Rooms", "Entire House"] as const;
// shortcut: cedis only, the calendar sync reads the amount as totalGhs; add USD when the bookings row can carry a currency.
export const BOOKED_CURRENCIES = ["GHS"] as const;

export interface SiteMessage {
  checkIn?: string; // YYYY-MM-DD
  checkOut?: string;
  room?: (typeof SITE_ROOMS)[number];
  guests?: number;
  name?: string;
  /** The total the site quoted, in cedis. */
  totalGhs?: number;
  /** The Ref line, e.g. "meta-siteboard-rounds". Absent when the guest didn't come from an ad. */
  siteRef?: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Fri, Jan 8, 2027" or "Jan 8, 2027" → "2027-01-08"; undefined if it isn't a real date. */
function siteDate(text: string | undefined): string | undefined {
  const m = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})/.exec(text ?? "");
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  const day = Number(m[2]);
  const d = new Date(Date.UTC(Number(m[3]), month, day));
  if (month < 0 || d.getUTCMonth() !== month || d.getUTCDate() !== day) return undefined;
  return d.toISOString().slice(0, 10);
}

const siteRoom = (text: string | undefined) =>
  SITE_ROOMS.find((r) => r.toLowerCase() === (text ?? "").trim().toLowerCase());

/** The site message in `body`, or null when it isn't one. Never throws. */
export function parseSiteMessage(body: string | null | undefined): SiteMessage | null {
  if (typeof body !== "string") return null;
  const text = body.slice(0, 4000).replace(/[’`]/g, "'").trim();
  const opener = /^Hello(?: Aracuya)?, I'd like to book\b([^\n]*)/i.exec(text);
  if (!opener || !/aracuya/i.test(opener[0])) return null;

  const line = (key: string) => new RegExp(`^${key}:[ \\t]*(\\S[^\\n]*)$`, "im").exec(text)?.[1].trim();
  const out: SiteMessage = {};

  // Widget text: "… book 2 Rooms at Aracuya from Jan 8, 2027 to Jan 10, 2027. (GH₵1,350/night)"
  const widget = /^\s*(.+?) at Aracuya(?: from (.+?) to (.+?)\.)?/i.exec(opener[1]);

  out.room = siteRoom(line("Room")) ?? siteRoom(widget?.[1]);
  out.checkIn = siteDate(line("Check-in")) ?? siteDate(widget?.[2]);
  out.checkOut = siteDate(line("Check-out")) ?? siteDate(widget?.[3]);
  if (!out.checkIn || !out.checkOut || out.checkOut <= out.checkIn) out.checkIn = out.checkOut = undefined;

  const guests = Number(line("Guests"));
  if (Number.isInteger(guests) && guests >= 1 && guests <= 50) out.guests = guests;
  const total = Number((line("Total") ?? "").replace(/[^\d.]/g, ""));
  if (Number.isFinite(total) && total > 0) out.totalGhs = total;
  out.name = line("Name")?.slice(0, 200);
  out.siteRef = line("Ref")?.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 100) || undefined;

  return JSON.parse(JSON.stringify(out)); // drops the undefined keys
}
