import { spawn } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { HOTEL, startFakes, webhookBody } from "./hub-sync.test-helper";
import { signBody } from "./signature";

// The real routes, db and logger over HTTP; Supabase, Meta and the hub are one local server.
const jobs = vi.hoisted(() => [] as (() => Promise<unknown>)[]);
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (job: () => Promise<unknown>) => jobs.push(job) }));
const session = vi.hoisted(() => ({ hotelId: "h1", email: "owner@example.com" }));
vi.mock("@/lib/admin/auth", () => ({ getSession: async () => session }));

const fakes = await startFakes();
process.env.SUPABASE_URL = fakes.url;
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";

const webhook = await import("@/app/api/whatsapp/webhook/route");
const siteboard = await import("@/app/api/whatsapp/siteboard-send/route");
const adminReply = await import("@/app/api/admin/chats/reply/route");
const cron = await import("@/app/api/cron/whatsapp-hub-sync/route");
const { messageEvent } = await import("./hub-sync");

const GUEST = "233200000001";
const UUID = "0b8f7a52-5a3e-4a7e-9d0c-3f1d2c4b5a69";
const T = 1798000000; // Meta's timestamp, seconds
const realFetch = globalThis.fetch;

/** What after() does once the response is out. */
const afterResponse = async () => {
  for (const job of jobs.splice(0)) await job();
};
const meta = async (field: string, value: object) => {
  const body = webhookBody(field, value);
  const res = await webhook.POST(new NextRequest("http://x/api/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": signBody(body, "app-secret") } }));
  expect(res.status).toBe(200);
};
const guestWrites = (id: string, over: object = { type: "text", text: { body: "A room for Friday?" } }) =>
  meta("messages", { contacts: [{ profile: { name: "Ama" }, wa_id: GUEST }], messages: [{ from: GUEST, id, timestamp: String(T), ...over }] });
const echo = (id: string, body = "Yes, we have a room") =>
  meta("smb_message_echoes", { message_echoes: [{ from: "233597957528", to: GUEST, id, timestamp: String(T + 60), type: "text", text: { body } }] });
const status = (id: string, s: string, errors?: object[]) => meta("messages", { statuses: [{ id, status: s, timestamp: String(T + 90), recipient_id: GUEST, errors }] });
const reply = async (over: object = {}, key = "siteboard-key") => {
  const res = await siteboard.POST(
    new NextRequest("http://x/api/whatsapp/siteboard-send", {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({ hotel: "aracuya", to: `+${GUEST}`, body: "See you Friday", client_id: UUID, ...over }),
    }),
  );
  return { status: res.status, body: await res.json() };
};
const runCron = (auth = "Bearer cron") => cron.POST(new NextRequest("http://x/api/cron/whatsapp-hub-sync", { method: "POST", headers: { authorization: auth } }));

const synced = () => fakes.hub.filter((h) => h.path === "/api/ingest/whatsapp").map((h) => h.body);
const leads = () => fakes.hub.filter((h) => h.path === "/api/ingest/lead");
const messages = () => fakes.tables.chat_messages ?? [];
const waiting = () => fakes.tables.whatsapp_hub_outbox ?? [];

beforeAll(() => {
  // Meta's address is fixed in graph.ts: send those calls to the local server.
  vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
    realFetch(typeof url === "string" ? url.replace("https://graph.facebook.com", fakes.url) : url, init));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await fakes.close();
});
beforeEach(() => {
  jobs.length = 0;
  fakes.tables = { hotels: [{ ...HOTEL }] };
  fakes.hub.length = fakes.meta.length = 0;
  fakes.hubStatus = 200;
  fakes.metaAnswer = fakes.onMeta = null;
  for (const [k, v] of Object.entries({
    WHATSAPP_APP_SECRET: "app-secret", CRON_SECRET: "cron", SITEBOARD_WHATSAPP_KEY: "siteboard-key", RESEND_API_KEY: "",
    WHATSAPP_HUB_SYNC_HOTELS: "other, aracuya", HUB_INGEST_TOKEN: "hub-token", HUB_LEAD_SITES: "aracuya=aracuya-site",
    HUB_LEAD_URL: `${fakes.url}/api/ingest/lead`, HUB_WHATSAPP_URL: `${fakes.url}/api/ingest/whatsapp`,
  })) vi.stubEnv(k, v);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Abeiku -> hub", () => {
  it("guest message: in/guest, posted after the answer to Meta; the lead alert still goes", async () => {
    await guestWrites("wamid.1");
    expect(messages()).toHaveLength(1);
    expect(leads()).toHaveLength(1);
    expect(synced()).toEqual([]);
    await afterResponse();
    expect(synced()).toEqual([
      { event: "message", site: "aracuya-site", id: "wamid.1", direction: "in", phone: `+${GUEST}`, name: "Ama", type: "text", body: "A room for Friday?", sent_at: new Date(T * 1000).toISOString(), sent_from: "guest" },
    ]);
    expect(fakes.hub.at(-1)?.auth).toBe("Bearer hub-token");
    expect(waiting()).toEqual([]);
  });

  it("reply typed in the WhatsApp Business app: out/whatsapp_app with the guest's number and name; delivered twice, stored once", async () => {
    await guestWrites("wamid.1");
    await echo("wamid.2");
    await echo("wamid.2");
    await afterResponse();
    expect(messages()).toHaveLength(2);
    expect(synced().slice(1)).toEqual([
      expect.objectContaining({ id: "wamid.2", direction: "out", sent_from: "whatsapp_app", phone: `+${GUEST}`, name: "Ama", body: "Yes, we have a room" }),
    ]);
  });

  it("reply from Abeiku's inbox: out/abeiku", async () => {
    await guestWrites("wamid.1");
    const conversationId = fakes.tables.conversations[0].id;
    const res = await adminReply.POST(new NextRequest("http://x", { method: "POST", body: JSON.stringify({ conversationId, message: "Hello", type: "free_text" }) }));
    expect(res.status).toBe(200);
    await afterResponse();
    expect(synced()[1]).toMatchObject({ id: "wamid.OUT1", direction: "out", sent_from: "abeiku", type: "text", body: "Hello" });
  });

  it("statuses of stored messages only, with Meta's reason for a failure", async () => {
    await echo("wamid.2");
    await status("wamid.2", "delivered");
    await status("wamid.2", "sent"); // late: not a step back
    await status("wamid.2", "failed", [{ code: 131026, title: "Message undeliverable" }]);
    await status("wamid.ALERT", "read"); // a booking alert to the manager
    await afterResponse();
    expect(synced().filter((e) => e.event === "status")).toEqual([
      { event: "status", site: "aracuya-site", id: "wamid.2", status: "delivered", error: null },
      { event: "status", site: "aracuya-site", id: "wamid.2", status: "failed", error: "131026: Message undeliverable" },
    ]);
  });

  it("photo and voice note become words, a caption stays, a reaction is not sent", async () => {
    await guestWrites("wamid.1", { type: "image", image: { id: "m" } });
    await guestWrites("wamid.2", { type: "image", image: { id: "m", caption: "Our car" } });
    await guestWrites("wamid.3", { type: "audio", audio: { id: "m" } });
    await guestWrites("wamid.4", { type: "reaction", reaction: { message_id: "wamid.2", emoji: "👍" } });
    await afterResponse();
    expect(messages()).toHaveLength(4);
    expect(synced().map((m) => m.body)).toEqual(["Photo", "Our car", "Voice note"]);
  });

  it("hub down: everything stored, nothing lost, sent in order by the cron once it is back", async () => {
    fakes.hubStatus = 503;
    await guestWrites("wamid.1");
    await echo("wamid.2");
    await status("wamid.2", "read");
    await afterResponse();
    expect(messages()).toHaveLength(2);
    expect(waiting().map((w) => (w.payload as { event: string }).event)).toEqual(["message", "message", "message", "status"]);
    expect((await runCron()).status).toBe(502);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/Ama|233200000001|Friday|hub-token/);

    fakes.hubStatus = 200;
    const res = await runCron();
    expect(await res.json()).toMatchObject({ ok: true, refused: 0 });
    const firsts = [...new Set(synced().map((e) => `${e.event} ${e.id}`))]; // repeats left out, as the hub does
    expect(firsts).toEqual(["message wamid.1", "message wamid.2", "status wamid.2"]);
    expect(waiting()).toEqual([]);
  });

  // As the Beelink send scripts do: straight into chat_messages, no recordMessage.
  const scriptStores = (id: string, over: object = {}) => {
    fakes.tables.conversations = [{ id: "c1", hotel_id: "h1", phone: GUEST, guest_name: "Ama" }];
    (fakes.tables.chat_messages ??= []).push({
      id, hotel_id: "h1", conversation_id: "c1", phone: GUEST, direction: "outbound", message_type: "admin_reply", body: "Yes, Friday is free",
      sender_type: "admin", sender_name: "Maddie", wa_message_id: id, created_at: new Date().toISOString(), ...over,
    });
  };
  const scriptReply = { event: "message", id: "wamid.S", direction: "out", sent_from: "abeiku", type: "text", phone: `+${GUEST}`, name: "Ama", body: "Yes, Friday is free" };

  it("reply a script stored itself: its first status brings the message along, before the status", async () => {
    scriptStores("wamid.S");
    await status("wamid.S", "delivered");
    await afterResponse();
    expect(synced()).toEqual([expect.objectContaining(scriptReply), { event: "status", site: "aracuya-site", id: "wamid.S", status: "delivered", error: null }]);
  });

  it("status before its row: nothing queued then; the cron sends the message, and the next status follows", async () => {
    await status("wamid.S", "sent");
    expect(waiting()).toEqual([]);
    scriptStores("wamid.S");
    expect(await (await runCron()).json()).toEqual({ ok: true, sent: 1, refused: 0 });
    expect(synced()).toEqual([expect.objectContaining(scriptReply)]);
    await status("wamid.S", "read");
    await afterResponse();
    expect(synced().at(-1)).toMatchObject({ event: "status", id: "wamid.S", status: "read" });
  });

  it("the cron takes only messages of the last 15 minutes, of hotels that are switched on", async () => {
    scriptStores("wamid.OLD", { created_at: new Date(Date.now() - 16 * 60_000).toISOString() });
    scriptStores("wamid.OTHER", { hotel_id: "h2" });
    fakes.tables.hotels.push({ ...HOTEL, id: "h2", slug: "riverside", whatsapp_phone_number_id: "PNID2" });
    scriptStores("wamid.S");
    await runCron();
    expect(synced().map((e) => e.id)).toEqual(["wamid.S"]);
  });

  it("an event the hub refuses is kept but doesn't block the next ones", async () => {
    await guestWrites("wamid.1");
    fakes.hubStatus = 400;
    await afterResponse();
    fakes.hubStatus = 200;
    await guestWrites("wamid.2");
    await afterResponse();
    expect(synced().map((e) => e.id)).toEqual(["wamid.2"]);
    expect(waiting()).toEqual([expect.objectContaining({ refused_at: expect.any(String) })]);
  });

  it("switch unset, or another hotel's: stored and alerted as before, nothing queued", async () => {
    for (const v of ["", "other"]) {
      vi.stubEnv("WHATSAPP_HUB_SYNC_HOTELS", v);
      await guestWrites(`wamid.${v}1`);
      await status(`wamid.${v}1`, "read");
    }
    expect(messages()).toHaveLength(2);
    expect(leads()).toHaveLength(1);
    expect(waiting()).toEqual([]);
    expect(jobs).toEqual([]);
  });

  it("cron refuses a wrong secret; simulator messages are never sent", async () => {
    expect((await runCron("Bearer nope")).status).toBe(401);
    expect(messageEvent({ phone: GUEST, direction: "inbound", message_type: "text", body: "x", wa_message_id: "sim_1", created_at: new Date().toISOString() }, "s", null)).toBeNull();
  });
});

describe("POST /api/whatsapp/siteboard-send", () => {
  beforeEach(async () => {
    await guestWrites("wamid.1");
    await afterResponse();
    fakes.hub.length = 0;
  });

  it("sends, stores one outbound admin message from Siteboard, and tells the hub", async () => {
    expect(await reply()).toEqual({ status: 200, body: { ok: true, id: "wamid.OUT1" } });
    expect(fakes.meta).toEqual([{ messaging_product: "whatsapp", to: GUEST, type: "text", text: { body: "See you Friday" } }]);
    await echo("wamid.OUT1", "See you Friday");
    await afterResponse();
    expect(messages()).toHaveLength(2);
    expect(messages()[1]).toMatchObject({ direction: "outbound", sender_type: "admin", sender_name: "Siteboard", wa_message_id: "wamid.OUT1" });
    expect(synced()).toEqual([expect.objectContaining({ id: "wamid.OUT1", direction: "out", sent_from: "siteboard", type: "text", body: "See you Friday" })]);
  });

  it("Meta's echo arriving before our own save: still one message, from Siteboard", async () => {
    fakes.onMeta = (id) => echo(id, "See you Friday");
    expect((await reply()).body.ok).toBe(true);
    expect(messages()).toHaveLength(2);
    expect(messages()[1]).toMatchObject({ sender_type: "admin", sender_name: "Siteboard" });
  });

  it("the same client_id twice, in a row or at once: one send", async () => {
    await reply();
    expect(await reply()).toEqual({ status: 200, body: { ok: true, id: "wamid.OUT1" } });
    const client_id = UUID.replace("0b", "1b");
    const both = await Promise.all([reply({ client_id }), reply({ client_id })]);
    expect(both.some((r) => r.status === 200)).toBe(true);
    expect(fakes.meta).toHaveLength(2);
    expect(messages()).toHaveLength(3);
  });

  it("no clear answer from Meta: never sent again; a clear refusal: may be tried again", async () => {
    fakes.metaAnswer = { status: 500, body: {} };
    expect((await reply()).body.code).toBe("meta_error");
    fakes.metaAnswer = null;
    expect(await reply()).toMatchObject({ status: 409, body: { ok: false, code: "meta_error" } });
    expect(fakes.meta).toHaveLength(1);

    const client_id = UUID.replace("0b", "1b");
    fakes.metaAnswer = { status: 400, body: { error: { message: "Recipient not allowed", code: 131030 } } };
    expect(await reply({ client_id })).toMatchObject({ status: 502, body: { code: "meta_error", error: "WhatsApp refused the message: Recipient not allowed" } });
    fakes.metaAnswer = { status: 400, body: { error: { message: "Re-engagement", code: 131047 } } };
    expect((await reply({ client_id })).body.code).toBe("window_closed");
    fakes.metaAnswer = null;
    expect((await reply({ client_id })).status).toBe(200);
    expect(messages()).toHaveLength(2);
  });

  it("window closed after 24 h: Meta is not called", async () => {
    messages()[0].created_at = new Date(Date.now() - 24 * 3600_000).toISOString();
    expect(await reply()).toMatchObject({ status: 409, body: { ok: false, code: "window_closed", error: expect.stringContaining("24 hours") } });
    expect(fakes.meta).toEqual([]);
  });

  it("wrong key, key unset, hotel not switched on, not connected, unknown guest, bad input: refused, Meta not called", async () => {
    expect(await reply({}, "wrong")).toMatchObject({ status: 401, body: { ok: false, code: "bad_request" } });
    expect(await reply({ hotel: "riverside" })).toMatchObject({ status: 403, body: { code: "not_connected" } });
    expect(await reply({ to: "+233200000009" })).toMatchObject({ status: 404, body: { code: "no_chat" } });
    for (const bad of [{ to: GUEST }, { body: "  " }, { body: "x".repeat(4097) }, { client_id: "1" }, { hotel: 5 }]) {
      expect(await reply(bad)).toMatchObject({ status: 400, body: { code: "bad_request" } });
    }
    fakes.tables.hotels[0].whatsapp_access_token = null;
    expect(await reply()).toMatchObject({ status: 409, body: { code: "not_connected" } });
    vi.stubEnv("SITEBOARD_WHATSAPP_KEY", "");
    expect(await reply({}, "")).toMatchObject({ status: 503, body: { code: "not_connected" } });
    expect(fakes.meta).toEqual([]);
  });
});

describe("scripts/whatsapp-hub-backfill.mjs", () => {
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const p = spawn(process.execPath, ["scripts/whatsapp-hub-backfill.mjs", "--hotel", "aracuya", ...args], { env: process.env });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("close", (code) => resolve({ code, out }));
    });

  it("counts by default; --send posts oldest first with the last status, and can run again", async () => {
    const row = { hotel_id: "h1", conversation_id: "c1", phone: GUEST, message_type: "text", sender_type: "admin", raw_payload: {} };
    fakes.tables.conversations = [{ id: "c1", hotel_id: "h1", guest_name: "Ama" }];
    fakes.tables.chat_messages = [
      { ...row, id: 3, direction: "outbound", sender_name: "WhatsApp Business app", body: "Yes", wa_message_id: "wamid.3", wa_status: "read", created_at: "2026-12-23T10:00:00.000Z" },
      { ...row, id: 2, direction: "inbound", body: "Hi", wa_message_id: "wamid.2", created_at: "2026-12-22T10:00:00.000Z" },
      { ...row, id: 1, direction: "inbound", body: "Old", wa_message_id: "wamid.1", created_at: "2026-12-21T10:00:00.000Z" },
      { ...row, id: 4, direction: "inbound", message_type: "reaction", body: "Reacted", wa_message_id: "wamid.4", created_at: "2026-12-24T10:00:00.000Z" },
    ];
    const dry = await run();
    expect(dry).toEqual({ code: 0, out: 'dry run, nothing sent: {"stored":3,"in":1,"out":1,"statuses":1,"skipped":1,"refused":0}\n' });
    expect(synced()).toEqual([]);

    expect((await run("--send")).code).toBe(0);
    expect(synced().map((e) => [e.event, e.id, e.sent_from ?? e.status])).toEqual([
      ["message", "wamid.2", "guest"],
      ["message", "wamid.3", "whatsapp_app"],
      ["status", "wamid.3", "read"],
    ]);
    fakes.hubStatus = 503;
    const down = await run("--send");
    expect(down.code).toBe(1);
    expect(down.out).toContain("Run it again");
  }, 60_000);
});
