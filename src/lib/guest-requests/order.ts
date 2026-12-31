// Reads a meal order against the hotel's own meals. Pure. Strict on purpose: every word has to be
// understood and every meal has to be one on the list, else null and a person reads the message.

import type { Hotel } from "@/lib/db";

export interface OrderLine {
  name: string;
  count: number;
  /** Per piece; 0 = no price set. */
  price: number;
}

const words = (s: string) => new Set(s.split(" "));
const FILLER = words(
  "i i'd i'll we we'd we'll me us can could may would will like want have get order take bring send need please pls hi hello hey good morning afternoon evening " +
    "thanks thank you to the of and with also plus for our my room some breakfast lunch dinner supper today tonight tomorrow plate plates portion portions x is it that",
);
/** Too common to name a meal by themselves. */
const WEAK = words("a an and of or the with in on for to no without plate plates portion portions x breakfast lunch dinner supper");
const SIGNAL = /\b(order|want|need|get|bring|send|take|please|pls|(can|could|may) (i|we) have|would like|'d like|('| wi)ll have)\b/;
const COUNTS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const TIME = /\b(?:(?:at|around|about|by)\s+\d{1,2}(?:[:.]\d\d)?\s*(?:am|pm)?|\d{1,2}(?:[:.]\d\d)?\s*(?:am|pm))\b/g;

const tokens = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
const singular = (w: string) => (w.length > 3 ? w.replace(/(?<!s)s$/, "") : w);

export function menuItems(hotel: Pick<Hotel, "room_service_menu">): { name: string; price: number }[] {
  return (hotel.room_service_menu ?? []).flatMap((c) => c.items ?? []).filter((i) => i.name);
}

export function parseOrder(text: string, menu: { name: string; price: number }[]): OrderLine[] | null {
  if (!menu.length || text.length > 300) return null;
  // Every run of words in a meal's name, kept only when it means one meal: "jollof", not "rice".
  const names = new Map<string, Set<number>>();
  const full = new Map<string, number>();
  menu.forEach((item, i) => {
    const t = tokens(item.name).map(singular);
    full.set(t.join(" "), i);
    for (let a = 0; a < t.length; a++)
      for (let b = a + 1; b <= t.length; b++) {
        const run = t.slice(a, b);
        if (!run.every((w) => WEAK.has(w) || /^\d+$/.test(w))) names.set(run.join(" "), (names.get(run.join(" ")) ?? new Set()).add(i));
      }
  });
  const find = (run: string) => full.get(run) ?? (names.get(run)?.size === 1 ? [...names.get(run)!][0] : undefined);

  const lower = text.toLowerCase().replace(/[’‘`]/g, "'");
  const said = tokens(lower.replace(TIME, " ").replace(/\b(\d+)x\b/g, " $1 ").replace(/\bx ?(\d+)\b/g, " x$1 "));
  const lines = new Map<number, number>();
  let count: number | null = null;
  let last: number | null = null; // the meal just named
  let counted = false;
  for (let i = 0; i < said.length; ) {
    let hit: number | undefined;
    let used = 0;
    for (let n = Math.min(8, said.length - i); n > 0 && hit === undefined; n--) {
      hit = find(said.slice(i, i + n).map(singular).join(" "));
      used = n;
    }
    if (hit !== undefined) {
      lines.set(hit, (lines.get(hit) ?? 0) + (count ?? 1));
      last = count === null ? hit : null;
      count = null;
      i += used;
      continue;
    }
    const times = /^x(\d{1,2})$/.exec(said[i]); // "jollof x2"
    const w = times ? times[1] : said[i];
    i++;
    const number = COUNTS[w] ?? (/^\d{1,2}$/.test(w) ? Number(w) : null);
    if (number) {
      if (count !== null) return null;
      if (last !== null && (times || i === said.length)) lines.set(last, lines.get(last)! - 1 + number);
      else count = number;
      last = null;
      counted ||= !["a", "an"].includes(w);
    } else if (FILLER.has(w)) {
      last = null;
    } else return null;
  }
  if (!lines.size || count !== null || (!counted && !SIGNAL.test(lower))) return null;
  return [...lines].map(([i, n]) => ({ name: menu[i].name, count: n, price: Number(menu[i].price) || 0 }));
}

/** "2 x Jollof rice (GHS 160), 1 x Fish (GHS 90), total GHS 250"; no total while a price is missing. */
export function orderText(lines: OrderLine[], currency: string): string {
  const money = (n: number) => `${currency} ${Math.round(n * 100) / 100}`;
  const list = lines.map((l) => `${l.count} x ${l.name}${l.price ? ` (${money(l.count * l.price)})` : ""}`).join(", ");
  return lines.every((l) => l.price) ? `${list}, total ${money(lines.reduce((sum, l) => sum + l.count * l.price, 0))}` : list;
}
