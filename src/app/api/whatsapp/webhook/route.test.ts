import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { signBody } from "@/lib/whatsapp/signature";

const hotel = { id: "h1", slug: "aracuya", name: "Aracuya", whatsapp_booking_bot_enabled: false };
const recordMessage = vi.fn<(p: unknown) => Promise<boolean>>(async () => true);
const handleMessage = vi.fn(async () => {});
const markAsRead = vi.fn<(id: string) => Promise<object>>(async () => ({}));
const conv = { id: "c1", phone: "233200000001", guest_state: "lead", step: "idle", guest_name: null, last_message_at: null as string | null };

// `from` is unset by default (lookups fail, as before); the reaction test sets it to a fake chat_messages table.
const fakeSupabase = vi.hoisted(() => ({}) as { from?: (table: string) => unknown });
vi.mock("@/lib/supabase/client", () => ({ supabase: fakeSupabase }));
const updateAlertDeliveryStatus = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/delivery-log", () => ({ updateAlertDeliveryStatus: (...a: unknown[]) => updateAlertDeliveryStatus(...a) }));
vi.mock("@/lib/whatsapp/client", () => ({ markAsRead: (id: string) => markAsRead(id) }));
vi.mock("@/lib/whatsapp/state-machine", () => ({ handleMessage: () => handleMessage() }));
vi.mock("@/lib/whatsapp/chat-logger", () => ({ recordMessage: (p: unknown) => recordMessage(p), messageStored: async () => false }));
vi.mock("@/lib/db", () => ({
  getHotelByWhatsAppPhoneNumberId: vi.fn(async (id: string) => (id === "PNID" ? hotel : null)),
  determineGuestState: vi.fn(async () => "lead"),
  getConversation: vi.fn(async () => conv),
  upsertConversation: vi.fn(async () => conv),
}));

const { POST, GET } = await import("./route");

const SECRET = "app-secret-for-tests";
const payload = JSON.stringify({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "WABA",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "233597957528", phone_number_id: "PNID" },
            contacts: [{ profile: { name: "Ama" }, wa_id: "233200000001" }],
            messages: [{ from: "233200000001", id: "wamid.1", timestamp: "1", type: "text", text: { body: "Hello, a room for Friday?" } }],
          },
        },
      ],
    },
  ],
});

const post = (body: string, sig?: string) =>
  POST(new NextRequest("https://abeiku.com/api/whatsapp/webhook", { method: "POST", body, headers: sig ? { "x-hub-signature-256": sig } : {} }));

const hubFetch = vi.fn<(url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>>(async () => ({ ok: true, status: 200 }));
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", hubFetch);
  conv.last_message_at = null;
  hotel.slug = "aracuya";
  delete fakeSupabase.from;
  process.env.HUB_INGEST_TOKEN = "hub-token";
  process.env.HUB_LEAD_SITES = "aracuya=aracuya";
  delete process.env.HUB_LEAD_URL;
  delete process.env.RESEND_API_KEY;
  process.env.WHATSAPP_APP_SECRET = SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = "verify-me";
});

describe("POST /api/whatsapp/webhook", () => {
  it("signed by Meta: 200 and the message is stored for the inbox (no bot, no read receipt)", async () => {
    const res = await post(payload, signBody(payload, SECRET));
    expect(res.status).toBe(200);
    expect(recordMessage).toHaveBeenCalledWith(
      expect.objectContaining({ hotelId: "h1", direction: "inbound", body: "Hello, a room for Friday?", waMessageId: "wamid.1", senderName: "Ama" })
    );
    expect(handleMessage).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("no signature: 401, nothing stored", async () => {
    const res = await post(payload);
    expect(res.status).toBe(401);
    expect(recordMessage).not.toHaveBeenCalled();
  });

  it("wrong secret or changed body: 401", async () => {
    expect((await post(payload, signBody(payload, "someone-else"))).status).toBe(401);
    expect((await post(payload.replace("Friday", "Monday"), signBody(payload, SECRET))).status).toBe(401);
    expect(recordMessage).not.toHaveBeenCalled();
  });

  it("WHATSAPP_APP_SECRET missing: refuses everything (fails closed)", async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    expect((await post(payload, signBody(payload, SECRET))).status).toBe(401);
    expect(recordMessage).not.toHaveBeenCalled();
  });

  it("coexistence echo (staff replied from the Business app) is stored as outbound", async () => {
    const echo = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "WABA", changes: [{ field: "smb_message_echoes", value: { metadata: { phone_number_id: "PNID" }, message_echoes: [{ from: "233597957528", to: "233200000001", id: "wamid.2", timestamp: "2", type: "text", text: { body: "Yes, we have a room" } }] } }] }],
    });
    expect((await post(echo, signBody(echo, SECRET))).status).toBe(200);
    expect(recordMessage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "outbound", senderType: "admin", body: "Yes, we have a room", phone: "233200000001" })
    );
  });

  it("delivery status of a booking alert updates alert_deliveries by wamid", async () => {
    const status = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "WABA", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PNID" }, statuses: [
        { id: "wamid.A", status: "read", timestamp: "3", recipient_id: "233551542355" },
        { id: "wamid.B", status: "failed", timestamp: "3", recipient_id: "17032326925", errors: [{ code: 131026, title: "Message undeliverable" }] },
      ] } }] }],
    });
    vi.spyOn(console, "error").mockImplementation(() => {}); // supabase is a stub here: the chat_messages lookup fails
    expect((await post(status, signBody(status, SECRET))).status).toBe(200);
    expect(updateAlertDeliveryStatus.mock.calls).toEqual([
      ["wamid.A", "read", null],
      ["wamid.B", "failed", "131026: Message undeliverable"],
    ]);
  });
});

describe("New WhatsApp message alert to the hub", () => {
  const send = () => post(payload, signBody(payload, SECRET));

  it("first message of a chat: one alert with name, number and first line", async () => {
    expect((await send()).status).toBe(200);
    expect(hubFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(hubFetch.mock.calls[0][1].body as string)).toEqual({
      site: "aracuya",
      external_id: "wa-233200000001-first",
      name: "Ama",
      phone: "+233200000001",
      message: "New WhatsApp message\n\nHello, a room for Friday?",
      page: "WhatsApp",
      is_test: false,
    });
  });

  it("a later message inside 24 h, or the same webhook delivered again: stored, no alert", async () => {
    conv.last_message_at = hoursAgo(1 / 60);
    expect((await send()).status).toBe(200);
    expect(recordMessage).toHaveBeenCalledTimes(1);
    expect(hubFetch).not.toHaveBeenCalled();
  });

  it("first message after 25 h of silence: alert again", async () => {
    conv.last_message_at = hoursAgo(25);
    await send();
    expect(hubFetch).toHaveBeenCalledTimes(1);
  });

  it("a hotel that is not switched on, or env unset: stored, nothing sent", async () => {
    hotel.slug = "other-hotel";
    await send();
    hotel.slug = "aracuya";
    delete process.env.HUB_INGEST_TOKEN;
    await send();
    expect(recordMessage).toHaveBeenCalledTimes(2);
    expect(hubFetch).not.toHaveBeenCalled();
  });

  it("echo from the phone, status update and reaction: no alert", async () => {
    const wrap = (field: string, value: object) =>
      JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field, value: { metadata: { phone_number_id: "PNID" }, ...value } }] }] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const body of [
      wrap("smb_message_echoes", { message_echoes: [{ from: "233597957528", to: "233200000001", id: "wamid.2", timestamp: "2", type: "text", text: { body: "Yes" } }] }),
      wrap("messages", { statuses: [{ id: "wamid.A", status: "read", timestamp: "3", recipient_id: "233200000001" }] }),
      wrap("messages", { messages: [{ from: "233200000001", id: "wamid.3", timestamp: "3", type: "reaction", reaction: { message_id: "wamid.2", emoji: "👍" } }] }),
    ]) {
      expect((await post(body, signBody(body, SECRET))).status).toBe(200);
    }
    expect(hubFetch).not.toHaveBeenCalled();
  });

  it("a reaction neither alerts nor counts toward the 24 h: the text after it still alerts", async () => {
    // Fake chat_messages: recordMessage adds rows, the lookup returns the newest row the filters leave.
    const rows: { message_type: string; created_at: string }[] = [];
    recordMessage.mockImplementation(async (p) => {
      rows.push({ message_type: (p as { messageType: string }).messageType, created_at: new Date().toISOString() });
      conv.last_message_at = new Date().toISOString(); // what the real one does, for reactions too
      return true;
    });
    fakeSupabase.from = () => {
      let left = [...rows];
      const chain: Record<string, unknown> = {
        neq: (col: "message_type", v: string) => ((left = left.filter((r) => r[col] !== v)), chain),
        maybeSingle: async () => ({ data: left.sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null, error: null }),
      };
      for (const m of ["select", "eq", "order", "limit"]) chain[m] = () => chain;
      return chain;
    };
    const guest = (id: string, rest: object) => {
      const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PNID" }, contacts: [{ profile: { name: "Ama" }, wa_id: "233200000001" }], messages: [{ from: "233200000001", id, timestamp: "1", ...rest }] } }] }] });
      return post(body, signBody(body, SECRET));
    };
    const reaction = { type: "reaction", reaction: { message_id: "wamid.1", emoji: "👍" } };

    await guest("wamid.1", { type: "text", text: { body: "Hello" } });
    expect(hubFetch).toHaveBeenCalledTimes(1);

    for (const r of rows) r.created_at = hoursAgo(30);
    conv.last_message_at = hoursAgo(30);
    await guest("wamid.2", reaction);
    expect(hubFetch).toHaveBeenCalledTimes(1);

    await guest("wamid.3", { type: "text", text: { body: "Can we book Friday?" } });
    expect(hubFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(hubFetch.mock.calls[1][1].body as string)).toMatchObject({ external_id: expect.stringMatching(/^wa-233200000001-/), message: "New WhatsApp message\n\nCan we book Friday?" });

    await guest("wamid.4", { type: "text", text: { body: "For two" } });
    expect(hubFetch).toHaveBeenCalledTimes(2);

    // A chat whose first event ever is a reaction: the text after it alerts.
    rows.length = 0;
    conv.last_message_at = null;
    await guest("wamid.5", reaction);
    expect(hubFetch).toHaveBeenCalledTimes(2);
    await guest("wamid.6", { type: "text", text: { body: "Hi" } });
    expect(hubFetch).toHaveBeenCalledTimes(3);
    expect(recordMessage).toHaveBeenCalledTimes(6);
  });

  it("hub down: the message is still stored, the webhook still answers 200, an ops alert without guest data", async () => {
    hubFetch.mockRejectedValueOnce(new Error("fetch failed"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send()).status).toBe(200);
    expect(recordMessage).toHaveBeenCalledTimes(1);
    expect(hubFetch).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("[ops-alert] whatsapp-inbox-alert");
    expect(logged).not.toMatch(/Ama|233200000001|Friday|hub-token/);
  });
});

describe("GET /api/whatsapp/webhook (Meta verification)", () => {
  const get = (token: string) =>
    GET(new NextRequest(`https://abeiku.com/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=12345`));
  it("right token: echoes the challenge", async () => {
    const res = await get("verify-me");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });
  it("wrong token: 403", async () => {
    expect((await get("nope")).status).toBe(403);
  });
});
