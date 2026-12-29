import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { signBody } from "./signature";

// The real route, db and logger on an in-memory database; Meta and the hub are a fake fetch.
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, fail: "" }));

vi.mock("@/lib/supabase/client", () => {
  const cell = (r: Row, col: string) => {
    const [c, key] = col.split("->>");
    return key ? (r[c] as Row)?.[key] ?? null : r[c] ?? null;
  };
  const from = (table: string) => {
    const tests: ((r: Row) => boolean)[] = [];
    let op: "select" | "update" | "insert" = "select";
    let values: Row = {};
    let desc = false;
    const run = async (one: boolean) => {
      await new Promise((r) => setTimeout(r, 0)); // lets concurrent webhooks interleave
      if (db.fail === `${table}.${op}`) return { data: null, error: { message: "db down for 233200000001", code: "XX000" } };
      const rows = (db.tables[table] ??= []);
      if (op === "insert") {
        if (table === "conversations" && rows.some((r) => r.phone === values.phone)) return { data: null, error: { message: "duplicate key", code: "23505" } };
        rows.push({ id: `${table}-${rows.length}`, created_at: new Date(Date.now() + rows.length).toISOString(), unread_count: 0, ...values });
        return { data: rows[rows.length - 1], error: null };
      }
      let hit = rows.filter((r) => tests.every((t) => t(r)));
      if (op === "update") for (const r of hit) Object.assign(r, values);
      hit = hit.map((r) => ({ ...r }));
      if (desc) hit.reverse(); // rows are kept in created_at order
      return { data: one ? (hit[0] ?? null) : hit, error: null };
    };
    const q: Record<string, unknown> = {
      insert: (v: Row) => ((op = "insert"), (values = v), q),
      update: (v: Row) => ((op = "update"), (values = v), q),
      eq: (c: string, v: unknown) => (tests.push((r) => cell(r, c) === v), q),
      is: (c: string, v: unknown) => (tests.push((r) => cell(r, c) === v), q),
      neq: (c: string, v: unknown) => (tests.push((r) => cell(r, c) !== v), q),
      like: (c: string, v: string) => (tests.push((r) => String(cell(r, c)).endsWith(v.slice(1))), q),
      order: (_c: string, o: { ascending: boolean }) => ((desc = !o.ascending), q),
      maybeSingle: () => run(true),
      single: () => run(true),
      then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => run(false).then(ok, no),
    };
    for (const m of ["select", "limit", "gte", "lte", "in"]) q[m] = () => q;
    return q;
  };
  const rpc = async (_n: string, a: { p_phone: string }) => {
    for (const c of db.tables.conversations) if (c.phone === a.p_phone) (c.unread_count as number)++;
    return { error: null };
  };
  return { supabase: { from, rpc } };
});
vi.mock("./state-machine", () => ({ handleMessage: vi.fn(async () => {}) }));

const { POST } = await import("@/app/api/whatsapp/webhook/route");
const { autoReplyOn, autoReplyText } = await import("./auto-reply");

const ASK_BOTH = "Hi, thanks for writing to Aracuya! Which dates are you looking at, and how many guests? You can see open dates here: https://aracuya.com/reserve";
const HAVE_DATES = "Hi, thanks for writing to Aracuya! We have your dates and will confirm them with you shortly.";
const ASK_GUESTS = `${HAVE_DATES} How many guests will you be?`;
const GUEST = "233200000001";

const calls: string[] = [];
const sends: { to: string; text: { body: string } }[] = [];
let meta: () => Promise<Response>;
const metaOk = async () => Response.json({ messages: [{ id: "wamid.reply" }] });

const text = (id: string, body: string, from = GUEST) => ({ from, id, timestamp: "1", type: "text", text: { body } });
const hook = async (value: object, field = "messages") => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field, value: { metadata: { phone_number_id: "PNID" }, ...value } }] }] });
  const headers = { "x-hub-signature-256": signBody(body, "s") };
  return (await POST(new NextRequest("https://abeiku.com/api/whatsapp/webhook", { method: "POST", body, headers }))).status;
};
const guest = (...messages: object[]) => hook({ contacts: [{ profile: { name: "Ama" } }], messages });
const messages = () => db.tables.chat_messages;
const hotel = () => db.tables.hotels[0];
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  db.fail = "";
  db.tables = {
    hotels: [{ id: "h1", slug: "aracuya", name: "Aracuya", active: true, whatsapp_phone_number_id: "PNID", whatsapp_access_token: "meta-token", alert_whatsapp: "+233551542355, +17035550100", contact_phone: "024 111 2222", momo_phone: null }],
    conversations: [],
    chat_messages: [],
    influencers: [{ id: "p1", whatsapp: "+233245550000" }],
  };
  vi.restoreAllMocks();
  calls.length = sends.length = 0;
  meta = metaOk;
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    if (!String(url).startsWith("https://graph.facebook.com/")) return calls.push("hub"), Response.json({});
    if (JSON.parse(init.body as string).status === "read") return Response.json({}); // the booking bot's read receipt
    calls.push(`meta after ${messages().length} stored`);
    sends.push(JSON.parse(init.body as string));
    return meta();
  });
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  delete process.env.RESEND_API_KEY;
  Object.assign(process.env, { WHATSAPP_APP_SECRET: "s", HUB_INGEST_TOKEN: "hub-token", HUB_LEAD_SITES: "aracuya=aracuya", WHATSAPP_AUTOREPLY_HOTELS: "other, aracuya" });
});

describe("automatic first reply", () => {
  it("first message ever: stored, alerted, then one reply; the chat still waits for a person", async () => {
    expect(await guest(text("m1", "Hello"))).toBe(200);
    expect(calls).toEqual(["hub", "meta after 1 stored"]);
    expect(sends).toEqual([{ messaging_product: "whatsapp", to: GUEST, type: "text", text: { body: ASK_BOTH } }]);
    expect(messages()[1]).toMatchObject({ direction: "outbound", sender_type: "bot", body: ASK_BOTH, wa_message_id: "wamid.reply" });
    expect(db.tables.conversations[0]).toMatchObject({ unread_count: 1, last_message_preview: "Hello" });
  });

  it("once per contact: later messages, a redelivery, and after 25 h of silence", async () => {
    await guest(text("m1", "Hello"));
    await guest(text("m2", "For two"));
    await guest(text("m1", "Hello"));
    for (const m of messages()) m.created_at = new Date(Date.now() - 25 * 3600_000).toISOString();
    await guest(text("m3", "Anyone?"));
    expect(sends).toHaveLength(1);
  });

  it("an album and a redelivered webhook at the same instant: one reply, every message stored", async () => {
    const photo = (id: string) => ({ from: GUEST, id, timestamp: "1", type: "image", image: { id } });
    await Promise.all([guest(photo("a")), guest(photo("b")), guest(photo("c")), guest(photo("a"))]);
    expect(sends).toHaveLength(1);
    expect(messages().filter((m) => m.direction === "inbound")).toHaveLength(4);
    expect(db.tables.conversations).toHaveLength(1);
  });

  it("several messages in one webhook: one reply, after all are stored", async () => {
    await guest(text("m1", "Hello"), text("m2", "For two"));
    expect(calls).toEqual(["hub", "meta after 2 stored"]);
  });

  it("not when a person wrote first, nor in a chat with older guest messages", async () => {
    await hook({ message_echoes: [{ ...text("e1", "Hi, Dan here"), to: GUEST }] }, "smb_message_echoes");
    await guest(text("m1", "Hello"));
    process.env.WHATSAPP_AUTOREPLY_HOTELS = "";
    await guest(text("m2", "Hello", "233200000002"));
    process.env.WHATSAPP_AUTOREPLY_HOTELS = "aracuya";
    for (const m of messages()) m.created_at = new Date(Date.now() - 48 * 3600_000).toISOString();
    await guest(text("m3", "Still there?", "233200000002"));
    expect(sends).toEqual([]);
  });

  it("a person's reply stored while the alert goes out: no reply", async () => {
    vi.stubGlobal("fetch", async (url: string | URL) => {
      if (String(url).includes("graph.facebook")) sends.push({} as never);
      messages().push({ hotel_id: "h1", conversation_id: "conversations-0", direction: "outbound", message_type: "text", created_at: new Date().toISOString() });
      return Response.json({});
    });
    await guest(text("m1", "Hello"));
    expect(sends).toEqual([]);
  });

  it.each([
    ["first alert number", "233551542355"],
    ["second alert number", "17035550100"],
    ["contact phone in local format", "233241112222"],
    ["partner", "233245550000"],
  ])("not to the team or partners: %s", async (_who, from) => {
    await guest(text("m1", "Hello", from));
    expect(messages()).toHaveLength(1);
    expect(sends).toEqual([]);
  });

  it("not for reactions, number-change notices or statuses", async () => {
    await guest({ from: GUEST, id: "r1", timestamp: "1", type: "reaction", reaction: { message_id: "x", emoji: "👍" } });
    await guest({ from: GUEST, id: "s1", timestamp: "1", type: "system", system: { body: "changed number" } });
    await hook({ statuses: [{ id: "x", status: "read", timestamp: "1", recipient_id: GUEST }] });
    expect(sends).toEqual([]);
  });

  it("a text after a reaction is still the first message", async () => {
    await guest({ from: GUEST, id: "r1", timestamp: "1", type: "reaction", reaction: { message_id: "x", emoji: "👍" } });
    await guest(text("m1", "Hello"));
    expect(sends).toHaveLength(1);
  });

  it("switch: unset, empty, another hotel, or the booking bot on: nothing, and no ops alert", async () => {
    delete process.env.WHATSAPP_AUTOREPLY_HOTELS;
    await guest(text("m1", "Hello", "233200000011"));
    process.env.WHATSAPP_AUTOREPLY_HOTELS = "";
    await guest(text("m2", "Hello", "233200000012"));
    process.env.WHATSAPP_AUTOREPLY_HOTELS = "other,aracuya";
    hotel().slug = "other"; // listed, but the text is Aracuya's
    await guest(text("m3", "Hello", "233200000013"));
    hotel().slug = "aracuya";
    hotel().whatsapp_booking_bot_enabled = true;
    await guest(text("m4", "Hello", "233200000014"));
    expect(sends).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    expect(autoReplyOn("aracuya", { NODE_ENV: "test", WHATSAPP_AUTOREPLY_HOTELS: "aracuya-2" })).toBe(false);
  });

  it.each(["influencers.select", "chat_messages.select", "chat_messages.insert"])("%s fails: nothing sent, still 200", async (fail) => {
    db.fail = fail;
    expect(await guest(text("m1", "Hello"))).toBe(200);
    expect(sends).toEqual([]);
  });

  it("team numbers unknown (column missing): nothing sent, ops alert", async () => {
    delete hotel().alert_whatsapp;
    await guest(text("m1", "Hello"));
    expect(sends).toEqual([]);
    expect(JSON.stringify(errors.mock.calls)).toContain("[ops-alert] whatsapp-auto-reply");
  });

  it.each([
    ["Meta refuses", async () => Response.json({ error: { message: `${GUEST} not allowed`, code: 131030 } }, { status: 400 })],
    ["timeout", async () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
  ])("%s: 200, stored, alerted, one try, an ops alert without guest data or token", async (_n, fail) => {
    meta = fail;
    expect(await guest(text("m1", "Hello, Friday?"))).toBe(200);
    await guest(text("m2", "Hello again"));
    expect(calls).toEqual(["hub", "meta after 1 stored"]);
    expect(messages()).toHaveLength(2);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("[ops-alert] whatsapp-auto-reply");
    expect(logged).not.toMatch(/Ama|233200000001|Friday|token/);
  });
});

describe("autoReplyText", () => {
  const card = "Hello, I'd like to book 1 Room at Aracuya from Jan 1, 2027 to Jan 3, 2027. (GH₵700/night)";
  it.each([
    ["plain question", "Hello, a room for Friday?", ASK_BOTH],
    ["photo", "[image]", ASK_BOTH],
    ["ask link, nothing filled", "Hello Aracuya, I have a question.\nMy dates: \nGuests: ", ASK_BOTH],
    ["CRLF, nothing filled", "Hi\r\nMy dates:\r\nGuests:\r\n", ASK_BOTH],
    ["only guests filled", "Hello Aracuya, I have a question.\nMy dates: \nGuests: 2", ASK_BOTH],
    ["card without dates", "Hello, I'd like to book 1 Room at Aracuya. (GH₵700/night)\nMy dates: \nGuests: \nRef: meta-xmas", ASK_BOTH],
    ["dates typed in", "Hello Aracuya, I have a question.\nMy dates: 8 to 10 Jan\nGuests: ", ASK_GUESTS],
    ["both typed in", "Hello Aracuya, I have a question.\nMy dates: 8 to 10 Jan\nGuests: 2", HAVE_DATES],
    ["card with dates", `${card}\nGuests: \nRef: meta-xmas`, ASK_GUESTS],
    ["card with dates and guests", `${card}\nGuests: 4`, HAVE_DATES],
    ["aracuya PR #52", `${card}\nNights: 2\nTotal: GH₵1,400\nGuests: \nRef: meta-xmas`, ASK_GUESTS],
    ["aracuya PR #52 with guests", `${card}\nNights: 2\nTotal: GH₵1,400\nGuests: two`, HAVE_DATES],
    ["Mobile Money request", "Hello Aracuya, I'd like to book and pay by Mobile Money.\n\nRoom: 1 Room\nCheck-in: Fri, Jan 8, 2027\nCheck-out: Sun, Jan 10, 2027\nNights: 2\nGuests: 2", HAVE_DATES],
  ])("%s", (_n, message, reply) => expect(autoReplyText(message)).toBe(reply));
});
