// Everything the bot talks to, in memory: a small PostgREST over plain tables, a fake Meta, and a
// stand-in for aracuya.com's four booking calls (its docs/bot-api.md). worldFetch() answers for all three.
// Used by the tests, and as a local server for a dev run by dev-server.test-helper.mjs. No "@/" imports:
// Node runs this file directly.

import { createHash, randomUUID } from "node:crypto";

type Row = Record<string, unknown>;
const json = (body: unknown, status = 200) => Response.json(body, { status });

// --- Database ---

export const tables: Record<string, Row[]> = {};
const UNIQUE: Record<string, string[]> = {
  conversations: ["hotel_id", "phone"],
  bookings: ["hotel_id", "source", "external_ref"],
  stay_messages: ["stay_key", "message"],
  referral_booking_events: ["hotel_id", "booking_ref", "event"],
};
const DEFAULTS: Record<string, Row> = {
  conversations: { guest_name: null, guest_state: "lead", step: "idle", context: {}, unread_count: 0, last_message_at: null },
  bookings: { source: null, external_ref: null, booking_group_id: null, paid_at: null, arrival_time: null, breakfast_time: null, breakfast_date: null, breakfast_daily: null, breakfast_daily_asked_at: null, dietary_needs: null },
};

const OPS: Record<string, (a: string, b: string) => boolean> = {
  eq: (a, b) => a === b, neq: (a, b) => a !== b, gte: (a, b) => a >= b, lte: (a, b) => a <= b, gt: (a, b) => a > b, lt: (a, b) => a < b,
};
function matches(row: Row, column: string, condition: string): boolean {
  if (condition.startsWith("not.")) return !matches(row, column, condition.slice(4));
  const [op, value] = [condition.slice(0, condition.indexOf(".")), condition.slice(condition.indexOf(".") + 1)];
  const path = column.split(/->>?/);
  const cell = path.reduce<unknown>((value, key) => (value as Row | null)?.[key], row) ?? null;
  if (op === "is") return value === "null" ? cell === null : String(cell) === value;
  if (cell === null) return false;
  if (op === "in") return value.slice(1, -1).split(",").map((v) => v.replace(/^"|"$/g, "")).includes(String(cell));
  if (!OPS[op]) throw new Error(`fake database: no operator ${op}`);
  return OPS[op](String(cell), value);
}

async function database(url: URL, request: Request): Promise<Response> {
  const table = url.pathname.replace("/rest/v1/", "");
  if (table.startsWith("rpc/")) return json(null);
  const rows = (tables[table] ??= []);
  // Read first: finding and changing the rows is one step, as in a real database.
  const body = ["POST", "PATCH"].includes(request.method) ? await request.json() : undefined;
  const prefer = request.headers.get("prefer") ?? "";
  const filters = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "offset", "on_conflict", "columns", "or"].includes(k));
  // Only the plain form "(a.is.null,b.neq.x)"; elsewhere `or` stays ignored.
  const either = [...(url.searchParams.get("or") ?? "").matchAll(/([\w>-]+->>\w+)\.((?:is|neq|eq)\.[^,)]+)/g)];
  let hit = rows.filter((r) => filters.every(([k, v]) => matches(r, k, v)) && (!either.length || either.some(([, k, v]) => matches(r, k, v))));

  if (request.method === "POST") {
    hit = [];
    for (const row of Array.isArray(body) ? body : [body]) {
      const made: Row = { id: randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...DEFAULTS[table], ...row };
      const keys = UNIQUE[table];
      if (keys && rows.some((r) => keys.every((k) => made[k] != null && r[k] === made[k]))) {
        if (prefer.includes("ignore-duplicates")) continue;
        return json({ code: "23505", message: "duplicate key" }, 409);
      }
      rows.push(made);
      hit.push(made);
    }
  } else if (request.method === "PATCH") {
    hit.forEach((r) => Object.assign(r, body));
  } else if (request.method === "DELETE") {
    tables[table] = rows.filter((r) => !hit.includes(r));
  }

  for (const order of (url.searchParams.get("order") ?? "").split(",").filter(Boolean).reverse()) {
    const [column, direction] = order.split(".");
    hit = [...hit].sort((a, b) => String(a[column] ?? "").localeCompare(String(b[column] ?? "")) * (direction === "desc" ? -1 : 1));
  }
  const from = Number(url.searchParams.get("offset") ?? 0);
  hit = hit.slice(from, from + Number(url.searchParams.get("limit") ?? 1000));
  if (request.method !== "GET" && request.method !== "HEAD" && !prefer.includes("return=representation")) return new Response(null, { status: 204 });
  if (request.headers.get("accept")?.includes("pgrst.object")) {
    return hit.length === 1 ? json(hit[0]) : json({ code: "PGRST116", message: "not one row", details: `The result contains ${hit.length} rows` }, 406);
  }
  return new Response(JSON.stringify(hit), { headers: { "Content-Type": "application/json", "Content-Range": `0-${hit.length}/${hit.length}` } });
}

// --- Meta ---

/** Every message sent to a guest, in order. `fail`: Meta refuses the next ones. */
export const meta = { sent: [] as Row[], fail: false };

/** What the guest sees: the text, then [button|button] or <link>. */
export function shown(m: Row): string {
  const i = m.interactive as { type: string; body: { text: string }; action: { buttons?: { reply: { title: string } }[]; parameters?: { url: string } } } | undefined;
  if (i) return `${i.body.text}${i.action.buttons ? ` [${i.action.buttons.map((b) => b.reply.title).join("|")}]` : ""}${i.action.parameters ? ` <${i.action.parameters.url}>` : ""}`;
  const template = m.template as { name: string; components?: { parameters: { text: string }[] }[] } | undefined;
  if (template) return `{${template.name}: ${(template.components ?? []).flatMap((c) => c.parameters.map((p) => p.text)).join(" / ")}}`;
  return (m.text as { body: string } | undefined)?.body ?? `(${m.type})`;
}

// --- aracuya.com ---

type Status = "hold" | "confirmed" | "expired" | "released" | "paid_not_confirmed";
export interface FakeBooking {
  bookingId: string; key: string; phone: string; status: Status; paid?: boolean; rooms: number; checkIn: string; checkOut: string;
  name: string; guests: number; method: string; totalGhs: number; payUrl: string; currency: string; amount: number; expiresAt: string;
}
export const SITE_SECRET = "bot-secret-for-tests-only";
const TIERS = [
  { rooms: 1, label: "1 Room", nightlyGhs: 700 },
  { rooms: 2, label: "2 Rooms", nightlyGhs: 1350 },
  { rooms: 3, label: "Entire House", nightlyGhs: 2000 },
];
export const site = {
  bookings: [] as FakeBooking[],
  /** Nights someone else has. */
  taken: [] as string[],
  /** Answers for the next calls, oldest first: an error code, "timeout" (the call runs, the answer is lost) or "ok". */
  next: [] as string[],
  down: false,
  calls: [] as { path: string; body?: Row }[],
};

const HTTP: Record<string, number> = { invalid: 400, unauthorized: 401, not_found: 404, rate_limited: 429, upstream: 502, not_configured: 503, in_progress: 503 };
const refuse = (code: string, extra: object = {}) => json({ error: "text for the log, never for a guest", code, ...extra }, HTTP[code] ?? 409);
const nights = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(from); t < Date.parse(to); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
const open = (b: FakeBooking) => b.status === "hold" || b.status === "confirmed";

function free(checkIn: string, checkOut: string, phone?: string) {
  const busy = new Set([...site.taken, ...site.bookings.filter((b) => open(b) && !(b.status === "hold" && b.phone === phone)).flatMap((b) => nights(b.checkIn, b.checkOut))]);
  return nights(checkIn, checkOut).every((n) => !busy.has(n));
}

/** The guest pays on the page: in time it confirms, after the end it doesn't. */
export function pay(bookingId: string): FakeBooking {
  const b = site.bookings.find((x) => x.bookingId === bookingId)!;
  b.paid = true;
  b.status = b.status === "hold" ? "confirmed" : "paid_not_confirmed";
  return b;
}

/** The report the site posts to Abeiku for a paid booking. */
export const paidReport = (b: FakeBooking, source: string | null = "whatsapp_bot") => ({
  event: "paid", booking_ref: b.bookingId, ref_code: null, check_in: b.checkIn, check_out: b.checkOut, nights: nights(b.checkIn, b.checkOut).length,
  room_total_usd: null, total_ghs: b.totalGhs, ghs_per_usd: null, amount_paid: b.amount, currency: b.currency.toLowerCase(), paid_at: new Date().toISOString(),
  guest_name: b.name, guest_email: null, guest_phone: `+${b.phone.replace(/^\+/, "")}`, room: { id: String(b.rooms), name: TIERS[b.rooms - 1].label },
  rooms_count: b.rooms, guests: b.guests, source,
});

async function aracuya(url: URL, request: Request): Promise<Response> {
  const path = url.pathname.replace(/^.*\/api\/bot\//, "");
  const body = request.method === "POST" ? ((await request.json()) as Row) : undefined;
  site.calls.push({ path, body });
  if (request.headers.get("authorization") !== `Bearer ${SITE_SECRET}`) return refuse("unauthorized");
  if (site.down) throw new TypeError("fetch failed");
  const next = site.next.shift() ?? "ok";
  if (next !== "ok" && next !== "timeout") return refuse(next);
  const answer = siteAnswer(path, url, body);
  if (next === "timeout") throw new DOMException("timed out", "TimeoutError");
  return answer;
}

function siteAnswer(path: string, url: URL, body: Row | undefined): Response {
  const today = new Date().toISOString().slice(0, 10);
  if (path === "availability") {
    const [checkIn, checkOut] = [url.searchParams.get("checkIn")!, url.searchParams.get("checkOut")!];
    const n = nights(checkIn, checkOut).length;
    if (checkIn < today || !n || n > 30) return refuse("invalid");
    const available = free(checkIn, checkOut);
    return json({ checkIn, checkOut, nights: n, currency: "GHS", tiers: TIERS.map((t) => ({ ...t, available, totalGhs: t.nightlyGhs * n })) });
  }

  if (path === "hold") {
    const b = body as unknown as FakeBooking & { idempotency_key: string };
    const made = site.bookings.find((x) => x.key === b.idempotency_key);
    if (made && made.phone !== b.phone) return refuse("key_conflict");
    if (made) return made.status === "hold" ? json(made) : refuse("key_used", { bookingId: made.bookingId, status: made.status });
    if (!TIERS[b.rooms - 1] || b.guests > b.rooms * 2 || !b.name || b.checkIn < today) return refuse("invalid");
    const old = site.bookings.filter((x) => x.phone === b.phone && x.status === "hold");
    if (!free(b.checkIn, b.checkOut, b.phone)) return refuse("sold_out");
    const paid = old.find((x) => x.paid);
    if (paid) return refuse("already_paid", { bookingId: paid.bookingId, status: paid.status });
    old.forEach((x) => (x.status = "released"));
    const totalGhs = TIERS[b.rooms - 1].nightlyGhs * nights(b.checkIn, b.checkOut).length;
    const bookingId = `ARC-${createHash("sha256").update(b.idempotency_key).digest("hex").slice(0, 8).toUpperCase()}`;
    const card = b.method === "card";
    const hold: FakeBooking = {
      bookingId, key: b.idempotency_key, phone: b.phone, status: "hold", rooms: b.rooms, checkIn: b.checkIn, checkOut: b.checkOut, name: b.name, guests: b.guests,
      method: b.method, totalGhs, payUrl: `https://pay.example/${bookingId}`, currency: card ? "USD" : "GHS", amount: card ? Math.round((totalGhs / 15.5) * 100) / 100 : totalGhs,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    };
    site.bookings.push(hold);
    return json(hold);
  }

  const id = path === "cancel" ? body?.bookingId : url.searchParams.get("bookingId");
  const booking = site.bookings.find((x) => x.bookingId === id);
  if (!booking) return refuse("not_found");
  if (booking.status === "hold" && !booking.paid && Date.parse(booking.expiresAt) <= Date.now()) booking.status = "expired";
  if (path === "cancel") {
    if (booking.paid) return refuse("already_paid", { bookingId: id, status: booking.status });
    if (booking.status === "hold") booking.status = "released";
  }
  return json({ bookingId: id, status: booking.status });
}

// --- All together ---

export async function worldFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.pathname.startsWith("/rest/v1/")) return database(url, request);
  if (url.pathname.includes("/api/bot/")) return aracuya(url, request);
  if (url.hostname === "graph.facebook.com") {
    const body = (await request.json()) as Row;
    if (body.status === "read") return json({ success: true });
    if (meta.fail) return json({ error: { message: "refused", code: 131047 } }, 400);
    meta.sent.push(body);
    return json({ messages: [{ id: `wamid.out.${meta.sent.length}` }] });
  }
  throw new Error(`fake world: no real calls (${url.hostname})`);
}

export const HOTEL_ID = "00000000-0000-4000-8000-000000000001";
export function resetWorld() {
  for (const name of Object.keys(tables)) delete tables[name];
  tables.hotels = [
    {
      id: HOTEL_ID, slug: "aracuya", name: "Aracuya", active: true, whatsapp_booking_bot_enabled: true, currency: "GHS", contact_phone: null, contact_email: null,
      whatsapp_phone_number_id: "PNID", whatsapp_access_token: "meta-token", whatsapp_display_phone: "233200000000", check_in_time: "15:00", check_out_time: "11:00",
      wifi_password: null, room_service_menu: [], local_recommendations: [], google_place_id: null, location_city: "Beyin", location_country: "Ghana", fee_type: "flat", fee_value: 20,
    },
  ];
  tables.hotel_rooms = [
    {
      id: randomUUID(), hotel_id: HOTEL_ID, slug: "suite", name: "Aracuya", tagline: "A villa by the water", description: "A quiet house with wide views over the water.", size: "85 m²",
      bed_type: "King", occupancy: 2, total_rooms: 3, amenities: ["Panoramic views", "Rain shower", "Complimentary Wi-Fi"], images: { hero: "https://aracuya.example/hero.jpg" },
      pricing_tiers: [{ rooms: 1, price: 111, label: "1 Room" }], active: true, position: 0, room_type: "standard", group_id: null,
    },
  ];
  Object.assign(meta, { sent: [], fail: false });
  Object.assign(site, { bookings: [], taken: [], next: [], down: false, calls: [] });
}
