// Fallback: when Meta refuses a booking alert from the hotel's own number, it is sent once
// from the platform sender (WHATSAPP_ALERT_SENDER_HOTEL_ID). Unknown results never retry.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryAlertStore } from "./memory-alert-store.test-helper";
import { memoryHotelBookings } from "@/lib/bookings/memory-store.test-helper";
import type { HotelBookingRow } from "@/lib/bookings/hotel-bookings";

const ARACUYA = "75218f6b-a953-4b74-b5c8-abd040af21f1";
const TEST_HOTEL = "013b60e4-e55f-46f9-966b-70e0773f42e4";
const MANAGER = "233551542355";
const SECOND = "17032326925";
const SUMMARY = "New booking: Ama Mensah, 20 Nov";

type Row = Record<string, unknown>;
const hotels: Record<string, Row> = {};
/** What Meta does per "<sender id>" or "<sender id>:<to>": an Error to throw. No entry = accepted. */
const fails: Record<string, Error> = {};
const sent: { sender: string; to: string; bodyParams: string[] }[] = [];

vi.mock("@/lib/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/db", () => ({ getHotelById: vi.fn(async (id: string) => hotels[id] ?? null) }));
const opsAlert = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: (...a: unknown[]) => opsAlert(...a) }));
vi.mock("@/lib/whatsapp/client", async () => {
  const { getHotel } = await import("@/lib/hotel-context");
  return {
    sendTemplate: vi.fn(async (to: string, p: { bodyParams: string[] }) => {
      const sender = getHotel().id;
      sent.push({ sender, to, bodyParams: p.bodyParams });
      const err = fails[`${sender}:${to}`] ?? fails[sender];
      if (err) throw err;
      return `wamid.${sender === ARACUYA ? "own" : "platform"}.${to}`;
    }),
  };
});

const { metaWhatsAppAlerter, metaRefusal } = await import("./index");
const { alertBookingsNow } = await import("./booking-alerts");

/** The Error src/lib/whatsapp/client.ts throws for a non-2xx answer from Meta. */
const meta = (status: number, code: number, message: string) =>
  new Error(`WhatsApp API error: ${status} ${JSON.stringify({ error: { message, type: "OAuthException", code, fbtrace_id: "A1" } })}`);
const TEMPLATE_MISSING = meta(404, 132001, "(#132001) Template name does not exist in the translation");

const msg = (to = MANAGER) => ({ hotelId: ARACUYA, hotelName: "Aracuya", to, summary: SUMMARY });
const senders = () => sent.map((s) => s.sender);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  for (const o of [hotels, fails]) for (const k of Object.keys(o)) delete o[k];
  hotels[ARACUYA] = { id: ARACUYA, name: "Aracuya", whatsapp_access_token: "SECRET-own", whatsapp_phone_number_id: "111" };
  hotels[TEST_HOTEL] = { id: TEST_HOTEL, name: "Test Hotel", whatsapp_access_token: "SECRET-platform", whatsapp_phone_number_id: "222" };
  sent.length = 0;
  opsAlert.mockClear();
  vi.stubEnv("WHATSAPP_ALERT_SENDER_HOTEL_ID", TEST_HOTEL);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("metaRefusal", () => {
  it("a 4xx answer from Meta is a definite refusal: status and Meta code", () => {
    expect(metaRefusal(TEMPLATE_MISSING.message)).toBe("404/132001");
    expect(metaRefusal("WhatsApp API error: 400 not json")).toBe("400/?");
  });
  it("5xx, network errors, timeouts and anything else are not", () => {
    expect(metaRefusal(meta(500, 131000, "Something went wrong").message)).toBeNull();
    expect(metaRefusal("WhatsApp API error: 408 Request Timeout")).toBeNull();
    expect(metaRefusal("fetch failed")).toBeNull();
    expect(metaRefusal("The operation was aborted due to timeout")).toBeNull();
    expect(metaRefusal(undefined)).toBeNull();
  });
});

describe("own number refused by Meta: sent once from the platform sender", () => {
  it.each([
    ["template missing", TEMPLATE_MISSING, "404/132001"],
    ["template not approved", meta(400, 132015, "(#132015) Template is paused"), "400/132015"],
    ["template paused", meta(400, 132016, "(#132016) Template is disabled"), "400/132016"],
    ["payment problem", meta(400, 131042, "(#131042) Business eligibility payment issue"), "400/131042"],
    ["any other refusal (bad token)", meta(401, 190, "Error validating access token"), "401/190"],
  ])("%s", async (_name, err, reason) => {
    fails[ARACUYA] = err;
    expect(await metaWhatsAppAlerter(msg())).toEqual({ success: true, id: `wamid.platform.${MANAGER}` });
    expect(senders()).toEqual([ARACUYA, TEST_HOTEL]);
    expect(sent[1]).toMatchObject({ to: MANAGER, bodyParams: ["Aracuya", SUMMARY] });
    expect(opsAlert).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([[`[booking-alerts] WhatsApp alert for Aracuya sent from the platform sender: Meta refused its own number (${reason})`]]);
  });

  it("the log line has no guest data, recipient or token", async () => {
    fails[ARACUYA] = TEMPLATE_MISSING;
    await metaWhatsAppAlerter(msg());
    const line = String(warn.mock.calls[0][0]);
    for (const secret of ["Ama", SUMMARY, MANAGER, "SECRET"]) expect(line).not.toContain(secret);
  });

  it("own number accepted: no second send, no log", async () => {
    expect(await metaWhatsAppAlerter(msg())).toEqual({ success: true, id: `wamid.own.${MANAGER}` });
    expect(senders()).toEqual([ARACUYA]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("no retry when the result is unknown (never twice)", () => {
  it.each([
    ["timeout", Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })],
    ["network error", new TypeError("fetch failed")],
    ["Meta 5xx", meta(500, 131000, "Something went wrong")],
    ["HTTP 408 request timeout", new Error("WhatsApp API error: 408 Request Timeout")],
  ])("%s", async (_name, err) => {
    fails[ARACUYA] = err;
    const res = await metaWhatsAppAlerter(msg());
    expect(res).toEqual({ success: false, error: err.message });
    expect(senders()).toEqual([ARACUYA]);
    expect(opsAlert).toHaveBeenCalledTimes(1);
  });
});

describe("no fallback available", () => {
  const refusedOnly = async () => {
    fails[ARACUYA] = TEMPLATE_MISSING;
    expect(await metaWhatsAppAlerter(msg())).toEqual({ success: false, error: TEMPLATE_MISSING.message });
    expect(senders()).toEqual([ARACUYA]);
    expect(opsAlert).toHaveBeenCalledTimes(1);
  };
  it("platform sender not set", async () => {
    vi.stubEnv("WHATSAPP_ALERT_SENDER_HOTEL_ID", "");
    await refusedOnly();
  });
  it("platform sender not connected", async () => {
    hotels[TEST_HOTEL].whatsapp_access_token = null;
    await refusedOnly();
  });
  it("platform sender missing", async () => {
    delete hotels[TEST_HOTEL];
    await refusedOnly();
  });
  it("platform sender is the same hotel", async () => {
    vi.stubEnv("WHATSAPP_ALERT_SENDER_HOTEL_ID", ARACUYA);
    await refusedOnly();
  });
  it("a hotel already sending from the platform sender is not sent a second time", async () => {
    hotels[ARACUYA].whatsapp_access_token = null;
    fails[TEST_HOTEL] = TEMPLATE_MISSING;
    expect((await metaWhatsAppAlerter(msg())).success).toBe(false);
    expect(senders()).toEqual([TEST_HOTEL]);
    expect(opsAlert).toHaveBeenCalledTimes(1);
  });
});

describe("both fail", () => {
  it("one ops alert naming the hotel, with both errors; the fallback is tried once", async () => {
    fails[ARACUYA] = TEMPLATE_MISSING;
    fails[TEST_HOTEL] = meta(400, 131030, "(#131030) Recipient phone number not in allowed list");
    const res = await metaWhatsAppAlerter(msg());
    expect(res.success).toBe(false);
    expect(res.error).toContain("132001");
    expect(res.error).toContain("platform sender: WhatsApp API error: 400");
    expect(senders()).toEqual([ARACUYA, TEST_HOTEL]);
    expect(opsAlert.mock.calls).toEqual([["alert-send-whatsapp", "A WhatsApp booking alert for Aracuya was not sent", res.error]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("the fallback's own unknown result (timeout) is not retried either", async () => {
    fails[ARACUYA] = TEMPLATE_MISSING;
    fails[TEST_HOTEL] = new TypeError("fetch failed");
    expect((await metaWhatsAppAlerter(msg())).success).toBe(false);
    expect(senders()).toEqual([ARACUYA, TEST_HOTEL]);
  });
});

describe("two manager numbers through the real alert run", () => {
  it("one number failing on both senders doesn't stop the other; each number falls back on its own", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fails[ARACUYA] = TEMPLATE_MISSING;
    fails[`${TEST_HOTEL}:${MANAGER}`] = meta(400, 131030, "(#131030) Recipient phone number not in allowed list");
    const row = {
      id: "r1", hotel_id: ARACUYA, source: "airbnb", external_ref: "ev1", guest_name: "Ama Mensah", phone: null, guest_email: null,
      guests: 2, room_slug: "suite", rooms_count: 3, check_in: "2026-11-20", check_out: "2026-11-23", total_price: 0,
      currency: "GHS", payment_status: "unpaid", payment_provider: null, booking_status: "confirmed", calendar_event_id: null,
      ref_code: null, paid_at: null,
    } as HotelBookingRow;
    const hotel = { id: ARACUYA, name: "Aracuya", slug: "aracuya", alert_email: "info@aracuya.com", alert_whatsapp: `+${MANAGER}, +${SECOND}`, whatsappConnected: true, totalRooms: 3 };
    const { store } = memoryAlertStore(memoryHotelBookings([row]).rows, { hotels: [hotel] });
    const log = vi.spyOn(store, "logDeliveries");
    const run = () => alertBookingsNow({ store, mailer: async () => ({ success: true }), whatsapp: metaWhatsAppAlerter, hotelId: ARACUYA, ids: ["r1"], today: "2026-11-15" });

    expect(await run()).toMatchObject({ newSent: 1, whatsappSent: 1, failed: 0 });
    expect(sent.map((s) => [s.sender, s.to])).toEqual([
      [ARACUYA, MANAGER],
      [TEST_HOTEL, MANAGER],
      [ARACUYA, SECOND],
      [TEST_HOTEL, SECOND],
    ]);
    expect(log.mock.calls[0][0].filter((d) => d.channel === "whatsapp").map((d) => [d.recipient, d.status, d.provider_message_id])).toEqual([
      [MANAGER, "failed", null],
      [SECOND, "sent", `wamid.platform.${SECOND}`],
    ]);
    expect(opsAlert).toHaveBeenCalledTimes(1);

    await run();
    expect(sent).toHaveLength(4);
  });
});
