// What a guest's WhatsApp message from aracuya.com says. The site prefills two texts
// (aracuya: src/lib/booking/whatsapp.ts whatsappBookingText, and BookingWidget's
// getWhatsAppUrl); both may end in "Ref: <code>", where the guest came from (refMeaning). Pure: also used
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
  /** The Ref line exactly as written, e.g. "101800" or the older "meta-siteboard-rounds" (refMeaning). */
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

const lineOf = (text: string, key: string) => new RegExp(`^${key}:[ \\t]*(\\S[^\\n]*)$`, "im").exec(text)?.[1].trim();

/** The Ref line of any message, as written; undefined when it has none. */
export const refLine = (text: string | null | undefined) =>
  lineOf(text ?? "", "Ref")?.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 100) || undefined;

// A copy of aracuya.com's table (its src/lib/booking/ref-code.ts): a new source or campaign goes in both.
// [first digit, utm_source in older texts, what the manager reads]
const REF_SOURCES = [
  ["0", "", "No source"],
  ["1", "meta", "Meta ad"],
  ["2", "ig", "Instagram ad"],
  ["3", "google", "Google ad"],
  ["4", "tiktok", "TikTok ad"],
  ["5", "chatgpt.com", "ChatGPT"], // ChatGPT puts this on its ordinary links too, so it isn't called an ad
  ["9", "", "Other source"],
];
const REF_CAMPAIGNS: Record<string, string> = {
  "00": "",
  "01": "Siteboard rounds",
  "02": "Siteboard loop",
  "99": "campaign not in the list",
};

/**
 * What a Ref line means, for the manager: "101800" → "From: Meta ad, Siteboard rounds, saw GHS 800".
 * Digits: source (1), campaign (2), then optionally the 1 Room price the guest was shown (3 or 4).
 * Older texts ("meta-siteboard-rounds", "meta-jan.p800", "p700") read the same way; anything else is shown as written.
 * `ad`: the guest is known to come from an ad.
 */
export function refMeaning(ref: string): { label: string; ad: boolean } {
  let source: string | undefined;
  let campaign = "";
  let price: string | undefined;

  const code = /^(\d)(\d\d)(\d{3,4})?$/.exec(ref);
  const old = /^(?:(.+?)\.)?p(\d{3,4})$/.exec(ref);
  if (code) {
    source = REF_SOURCES.find((s) => s[0] === code[1])?.[2] ?? `Unknown source ${code[1]}`;
    campaign = REF_CAMPAIGNS[code[2]] ?? `unknown campaign ${code[2]}`;
    price = code[3];
  } else {
    const [, utm, rest] = /^([^-]*)-?(.*)$/.exec(old ? (old[1] ?? "") : ref)!;
    source = utm ? REF_SOURCES.find((s) => s[1] === utm.toLowerCase())?.[2] : old ? "No source" : undefined;
    campaign = rest.replace(/[-_]+/g, " ").trim();
    campaign = campaign.charAt(0).toUpperCase() + campaign.slice(1);
    price = old?.[2];
  }

  if (!source) return { label: `Ref: ${ref}`, ad: false };
  const from = source === "No source" && !campaign ? "Not from an ad" : `From: ${[source, campaign].filter(Boolean).join(", ")}`;
  return {
    label: price ? `${from}, saw GHS ${Number(price).toLocaleString("en-US")}` : from,
    ad: source.endsWith(" ad"),
  };
}

/** The site message in `body`, or null when it isn't one. Never throws. */
export function parseSiteMessage(body: string | null | undefined): SiteMessage | null {
  if (typeof body !== "string") return null;
  const text = body.slice(0, 4000).replace(/[’`]/g, "'").trim();
  const opener = /^Hello(?: Aracuya)?, I'd like to book\b([^\n]*)/i.exec(text);
  if (!opener || !/aracuya/i.test(opener[0])) return null;

  const line = (key: string) => lineOf(text, key);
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
  out.siteRef = refLine(text);

  return JSON.parse(JSON.stringify(out)); // drops the undefined keys
}
