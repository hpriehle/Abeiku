import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { HOTEL, startFakes, webhookBody } from "@/lib/whatsapp/hub-sync.test-helper";
import { signBody } from "@/lib/whatsapp/signature";

// The real routes, db and logger over HTTP; Supabase, Meta and the hub are one local server.
const jobs = vi.hoisted(() => [] as (() => Promise<unknown>)[]);
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (job: () => Promise<unknown>) => jobs.push(job) }));

const fakes = await startFakes();
process.env.SUPABASE_URL = fakes.url;
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
const { POST } = await import("./route");
const webhook = await import("@/app/api/whatsapp/webhook/route");

const PHONE = "233200000001";
const LINK = "https://aracuya.com/pay/ABC123";
const FORM = { booking_ref: "ABC123", phone: PHONE, name: "Ama", rooms: "1 Room", dates: "1 to 3 January", total: "GH₵1,400", link: LINK };
const TEXT = `Hello Ama, this is Aracuya Villas. We received your booking request for 1 Room, 1 to 3 January, GH₵1,400. You can reserve it and pay here: ${LINK} Any questions, just reply here.`;
const SENT = { status: 200, body: { sent: true, reason: "sent" } };
const DUPLICATE = { status: 200, body: { sent: false, reason: "duplicate" } };
const REFUSAL = { status: 400, body: { error: { message: "Business eligibility payment issue", code: 131042 } } };

const post = async (over: object | string = {}, auth: string | null = "Bearer secret", slug = "aracuya") => {
  const body = typeof over === "string" ? over : JSON.stringify({ ...FORM, ...over });
  const res = await POST(new NextRequest("http://x", { method: "POST", body, headers: auth ? { authorization: auth } : {} }), { params: Promise.resolve({ hotelSlug: slug }) });
  return { status: res.status, body: await res.json() };
};
const meta = async (value: object) => {
  const body = webhookBody("messages", value);
  await webhook.POST(new NextRequest("http://x", { method: "POST", body, headers: { "x-hub-signature-256": signBody(body, "app-secret") } }));
};
const failsLater = (id: string) => meta({ statuses: [{ id, status: "failed", timestamp: "1798000000", recipient_id: PHONE, errors: [{ code: 131042, title: "Business eligibility payment issue" }] }] });
const guestWrites = (id: string) =>
  meta({ contacts: [{ profile: { name: "Ama M" }, wa_id: PHONE }], messages: [{ from: PHONE, id, timestamp: "1798000000", type: "text", text: { body: "Is it still free?" } }] });
const personReplies = () => {
  const body = webhookBody("smb_message_echoes", { message_echoes: [{ from: "233597957528", to: PHONE, id: "wamid.E1", timestamp: "1798000100", type: "text", text: { body: "Hi Ama, Dan here" } }] });
  return webhook.POST(new NextRequest("http://x", { method: "POST", body, headers: { "x-hub-signature-256": signBody(body, "app-secret") } }));
};
const preview = () => rows("conversations")[0].last_message_preview;
const queued = () => rows("whatsapp_hub_outbox").map((r) => r.payload as Record<string, unknown>);
/** Alert lines logged since the last call. */
const alerts = () => {
  const calls = vi.mocked(console.error).mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[ops-alert]"));
  vi.mocked(console.error).mockClear();
  return calls;
};
const rows = (table: string) => fakes.tables[table] ?? [];
const realFetch = globalThis.fetch;

beforeAll(() => {
  // Meta's address is fixed in graph.ts: send those calls to the local server.
  vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
    realFetch(typeof url === "string" ? url.replace(/^https:\/\/graph\.facebook\.com/, fakes.url) : url, init));
});
afterAll(() => {
  vi.unstubAllGlobals();
  return fakes.close();
});
beforeEach(() => {
  jobs.length = fakes.meta.length = fakes.hub.length = 0;
  fakes.metaAnswer = fakes.onMeta = null;
  fakes.tables = { hotels: [{ ...HOTEL }] };
  // Same rule as docs/go-live-form-message.sql, which is what makes it atomic in Postgres.
  fakes.rpc.claim_whatsapp_form_send = (a) => {
    const sends = (fakes.tables.whatsapp_form_sends ??= []);
    const failed = (id: unknown) => rows("chat_messages").some((m) => id && m.wa_message_id === id && m.wa_status === "failed");
    const taken = sends.some((s) =>
      (s.booking_ref === a.p_booking_ref ||
        (s.phone === a.p_phone && s.rooms === a.p_rooms && s.dates === a.p_dates && Date.parse(s.created_at as string) > Date.now() - 24 * 3600_000)) &&
      !failed(s.wa_message_id));
    if (taken) return null;
    const row = { id: crypto.randomUUID(), booking_ref: a.p_booking_ref, phone: a.p_phone, rooms: a.p_rooms, dates: a.p_dates, wa_message_id: null, created_at: new Date().toISOString() };
    sends.push(row);
    return row.id;
  };
  vi.spyOn(console, "error").mockImplementation(() => {}).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  Object.assign(process.env, {
    ABEIKU_REFERRAL_SECRET: "secret", WHATSAPP_APP_SECRET: "app-secret", WHATSAPP_HUB_SYNC_HOTELS: "aracuya",
    HUB_INGEST_TOKEN: "hub-token", HUB_LEAD_SITES: "aracuya=aracuya", HUB_LEAD_URL: `${fakes.url}/api/ingest/lead`,
  });
  delete process.env.RESEND_API_KEY;
});

describe("POST /api/public/referral/[hotelSlug]/form-message", () => {
  it("sends the template at once and logs it in a new chat, for the inbox and the hub", async () => {
    expect(await post()).toEqual(SENT);
    expect(fakes.meta).toEqual([{
      messaging_product: "whatsapp", to: PHONE, type: "template",
      template: { name: "booking_request_received", language: { code: "en" }, components: [{ type: "body", parameters: ["Ama", "1 Room", "1 to 3 January", "GH₵1,400", LINK].map((text) => ({ type: "text", text })) }] },
    }]);
    expect(rows("conversations")).toMatchObject([{ phone: PHONE, guest_state: "lead", guest_name: "Ama", last_message_preview: TEXT.slice(0, 100) }]);
    expect(rows("chat_messages")).toMatchObject([{ direction: "outbound", sender_type: "bot", message_type: "template", body: TEXT, wa_message_id: "wamid.OUT1" }]);
    expect(rows("whatsapp_hub_outbox")).toMatchObject([{ payload: { event: "message", type: "template", direction: "out", sent_from: "abeiku", body: TEXT } }]);
  });

  it.each([["none", null], ["wrong", "Bearer nope"], ["no scheme", "secret"]])("401 with %s key", async (_n, auth) => {
    expect((await post({}, auth)).status).toBe(401);
    expect(fakes.meta).toEqual([]);
  });
  it("401 while the secret is not configured", async () => {
    delete process.env.ABEIKU_REFERRAL_SECRET;
    expect((await post({}, "Bearer undefined")).status).toBe(401);
  });

  it.each([
    ...Object.keys(FORM).flatMap((f) => [[`${f} missing`, { [f]: undefined }], [`${f} blank`, { [f]: "  " }], [`${f} not text`, { [f]: 5 }]] as [string, object][]),
    ["phone with +", { phone: `+${PHONE}` }],
    ["local phone", { phone: "0200000001" }],
    ["phone too long", { phone: "2332000000012345" }],
    ["http link", { link: "http://aracuya.com/pay/1" }],
    ["other site", { link: "https://aracuya.com.evil.test/pay/1" }],
    ["user part", { link: "https://aracuya.com@evil.test/" }],
    ["user on our host", { link: "https://evil.test@aracuya.com/" }],
    ["other port", { link: "https://aracuya.com:8443/" }],
    ["not a link", { link: "aracuya.com/pay/1" }],
    ["too long", { name: "x".repeat(101) }],
    ["broken JSON", "{"],
    ["null", "null"],
  ])("400 and nothing sent: %s", async (_n, over) => {
    expect((await post(over)).status).toBe(400);
    expect(fakes.meta).toEqual([]);
    expect(rows("conversations")).toEqual([]);
  });

  it("404 for an unknown hotel; not_connected without a number", async () => {
    expect((await post({}, "Bearer secret", "nope")).status).toBe(404);
    rows("hotels")[0].whatsapp_access_token = null;
    expect(await post()).toEqual({ status: 200, body: { sent: false, reason: "not_connected" } });
    expect(fakes.meta).toEqual([]);
  });

  it("an existing chat keeps its state, name and unread count", async () => {
    fakes.tables.conversations = [{ id: "c1", hotel_id: "h1", phone: PHONE, guest_state: "checked_in", guest_name: "Mrs Mensah", step: "idle", unread_count: 2 }];
    expect(await post()).toEqual(SENT);
    expect(rows("conversations")).toMatchObject([{ id: "c1", guest_state: "checked_in", guest_name: "Mrs Mensah", unread_count: 2 }]);
    expect(rows("chat_messages")).toMatchObject([{ conversation_id: "c1", guest_state: "checked_in" }]);
  });

  it("\"there\" is a greeting, not a name; line breaks don't reach Meta", async () => {
    await post({ name: "there", rooms: "1\n Room" });
    expect(rows("conversations")[0].guest_name).toBeNull();
    expect(rows("chat_messages")[0].body).toContain("Hello there, this is Aracuya Villas. We received your booking request for 1 Room,");
  });

  it("the same booking twice, or the same phone, dates and rooms within 24 h: one send", async () => {
    expect(await post()).toEqual(SENT);
    expect(await post({ dates: "5 to 6 January" })).toEqual(DUPLICATE);
    expect(await post({ booking_ref: "B2" })).toEqual(DUPLICATE);
    expect(await post({ booking_ref: "B3", dates: "5 to 6 January" })).toEqual(SENT);
    rows("whatsapp_form_sends")[0].created_at = new Date(Date.now() - 25 * 3600_000).toISOString();
    expect(await post()).toEqual(DUPLICATE); // the same booking: ever
    expect(await post({ booking_ref: "B4" })).toEqual(SENT);
    expect(fakes.meta).toHaveLength(3);
  });

  it("at the same moment: identical requests send once; two bookings of one guest share one chat", async () => {
    const same = await Promise.all([post(), post(), post()]);
    expect(same.filter((r) => r.body.sent)).toHaveLength(1);
    expect(same.map((r) => r.status)).toEqual([200, 200, 200]);
    fakes.tables.conversations = [];
    expect(await Promise.all([post({ booking_ref: "C1", dates: "a" }), post({ booking_ref: "C2", dates: "b" })])).toEqual([SENT, SENT]);
    expect(rows("conversations")).toHaveLength(1);
    expect(fakes.meta).toHaveLength(3);
  });

  it("refused by Meta: sent false, shown as failed in the inbox, and a retry sends", async () => {
    fakes.metaAnswer = REFUSAL;
    expect(await post()).toEqual({ status: 200, body: { sent: false, reason: "refused" } });
    expect(rows("chat_messages")).toMatchObject([{ body: TEXT, wa_status: "failed", wa_error: "131042: Business eligibility payment issue" }]);
    expect(preview()).toBe(`Not delivered: ${TEXT}`.slice(0, 100));
    const id = rows("chat_messages")[0].wa_message_id;
    expect(id).toMatch(/^unsent\./);
    expect(queued()).toMatchObject([
      { event: "message", id, type: "template", sent_from: "abeiku", body: TEXT },
      { event: "status", id, status: "failed", error: "131042: Business eligibility payment issue" },
    ]);
    fakes.metaAnswer = null;
    expect(await post()).toEqual(SENT);
    expect(preview()).toBe(TEXT.slice(0, 100));
  });

  it("refused later by status webhook: failed in the inbox, and a retry sends", async () => {
    expect(await post()).toEqual(SENT);
    await failsLater("wamid.OUT1");
    expect(rows("chat_messages")).toMatchObject([{ wa_status: "failed", wa_error: "131042: Business eligibility payment issue" }]);
    expect(preview()).toBe(`Not delivered: ${TEXT}`.slice(0, 100));
    expect(queued().at(-1)).toMatchObject({ event: "status", id: "wamid.OUT1", status: "failed" });
    expect(alerts()).toEqual(["[ops-alert] whatsapp-form-message:ABC123: Booking form WhatsApp for aracuya, booking ABC123: failed after sending (131042)"]);
    expect(await post()).toEqual(SENT);
    expect(preview()).toBe(TEXT.slice(0, 100));
    expect(await post()).toEqual(DUPLICATE);
  });

  it("a late failure doesn't relabel a chat a person has since answered; a reply clears the label", async () => {
    await post();
    await personReplies();
    await failsLater("wamid.OUT1");
    expect(preview()).toBe("Hi Ama, Dan here");
    fakes.tables.conversations = [];
    fakes.tables.chat_messages = [];
    fakes.metaAnswer = REFUSAL;
    await post({ booking_ref: "P2", dates: "c" });
    expect(preview()).toMatch(/^Not delivered: /);
    await personReplies();
    expect(preview()).toBe("Hi Ama, Dan here");
  });

  it("every failed booking raises its own alert, without phone or name", async () => {
    fakes.metaAnswer = REFUSAL;
    await post({ booking_ref: "A1" });
    await post({ booking_ref: "A2", phone: "233200000002" });
    const lines = alerts();
    expect(lines.map((l) => l.split(" ")[1])).toEqual(["whatsapp-form-message:A1:", "whatsapp-form-message:A2:"]);
    expect(lines.join()).not.toMatch(/2332000|Ama/);
  });

  it("no clear answer from Meta: shown as failed, and not sent again by itself", async () => {
    fakes.metaAnswer = { status: 503, body: {} };
    expect(await post()).toEqual({ status: 200, body: { sent: false, reason: "unconfirmed" } });
    expect(rows("chat_messages")).toMatchObject([{ wa_status: "failed" }]);
    expect(preview()).toMatch(/^Not delivered: /);
    expect(queued().map((e) => e.status ?? e.event)).toEqual(["message", "failed"]);
    fakes.metaAnswer = null;
    expect(await post()).toEqual(DUPLICATE);
  });

  it("without the SQL: 500 and nothing sent", async () => {
    fakes.rpc.claim_whatsapp_form_send = () => {
      throw new Error("Could not find the function");
    };
    expect((await post()).status).toBe(500);
    expect(fakes.meta).toEqual([]);
  });

  it("the guest's reply within 24 h still raises the new-message alert, once", async () => {
    await post();
    await guestWrites("wamid.1");
    await guestWrites("wamid.2");
    expect(fakes.hub.filter((h) => h.path === "/api/ingest/lead")).toHaveLength(1);
    expect(rows("conversations")).toMatchObject([{ guest_name: "Ama" }]);
  });
});
