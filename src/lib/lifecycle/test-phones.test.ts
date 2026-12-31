// A whole stay through the real routes (paid report, crons, signed webhook) with BOT_TEST_PHONES.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { signBody } from "@/lib/whatsapp/signature";
import { meta, resetWorld, shown, tables, worldFetch } from "@/lib/site-booking/fake-world.test-helper";

vi.mock("@/lib/alerts", () => ({ alertBookingIds: async () => {} }));
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: async () => {} }));
vi.stubEnv("SUPABASE_URL", "http://db.test");
vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");

const { POST: report } = await import("@/app/api/public/referral/[hotelSlug]/booking/route");
const { GET: lifecycle } = await import("@/app/api/cron/lifecycle/route");
const { POST: guestAlerts } = await import("@/app/api/cron/guest-alerts/route");
const { POST: webhook } = await import("@/app/api/whatsapp/webhook/route");

const TESTER = "233240000001";
const OTHER = "233240000002";
const MANAGER = "233550000001";
const auth = { authorization: "Bearer s" };
let seq = 0;

const paid = (ref: string, guest_phone: string) =>
  report(
    new NextRequest("https://x/", {
      method: "POST", headers: auth,
      body: JSON.stringify({ event: "paid", booking_ref: ref, ref_code: null, check_in: "2027-01-08", check_out: "2027-01-10", nights: 2, total_ghs: 4000, amount_paid: 4000, currency: "GHS", paid_at: new Date().toISOString(), guest_name: "Ama Mensah", guest_phone, rooms_count: 3, guests: 3 }),
    }),
    { params: Promise.resolve({ hotelSlug: "aracuya" }) },
  );

async function say(from: string, body: string) {
  const payload = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "W", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1", phone_number_id: "PNID" }, contacts: [{ profile: { name: "Ama" }, wa_id: from }], messages: [{ from, id: `wamid.in${++seq}`, timestamp: "1", type: "text", text: { body } }] } }] }],
  });
  const res = await webhook(new NextRequest("https://x/", { method: "POST", body: payload, headers: { "x-hub-signature-256": signBody(payload, "app") } }));
  expect(res.status).toBe(200);
}

/** Both guests book, stay and write the same; the crons run at the hours around every due time. Lists what `to` got: "MM-DD HH text". */
async function wholeStay() {
  const got: Record<string, string[]> = { [TESTER]: [], [OTHER]: [], [MANAGER]: [] };
  const says: Record<string, string[]> = { "01-08 19": ["8 AM", "yes", "no nuts please"], "01-09 09": ["What's the wifi password?"], "01-09 12": ["2 jollof please"] };
  let seen = 0;
  for (let t = Date.parse("2027-01-02T12:00Z"); t <= Date.parse("2027-01-11T12:00Z"); t += 3_600_000) {
    if (![9, 10, 11, 12, 17, 18, 19].includes(new Date(t).getUTCHours())) continue;
    vi.setSystemTime(t);
    const when = new Date(t).toISOString().slice(5, 13).replace("T", " ");
    if (when === "01-02 12") {
      expect((await paid("A", "+233 24 000 0001")).status).toBe(200);
      expect((await paid("B", `+${OTHER}`)).status).toBe(200);
    }
    for (const text of says[when] ?? []) for (const phone of [TESTER, OTHER]) await say(phone, text);
    await lifecycle(new NextRequest("https://x/", { headers: auth }));
    await guestAlerts(new NextRequest("https://x/", { method: "POST", headers: auth }));
    for (const m of meta.sent.slice(seen)) (got[m.to as string] ??= []).push(`${when} ${shown(m)}`);
    seen = meta.sent.length;
  }
  return got;
}

const EXPERIENCE = [
  "01-02 12 {stay_booked: Ama / Entire House / Fri 8 to Sun 10 January}",
  "01-07 10 {stay_tomorrow: Ama}",
  "01-08 18 {stay_breakfast: Ama}",
  "01-08 19 Breakfast is at 8 AM tomorrow. Same time every morning? [Yes|No]",
  "01-08 19 Breakfast is at 8 AM every morning.",
  "01-08 19 Thank you, noted.",
  "01-09 09 The wifi password is not-a-real-one",
  "01-09 12 We have your order: 2 x Jollof rice (GHS 160), total GHS 160.",
  "01-09 18 {stay_checkout: Ama}",
  "01-11 11 {stay_thanks: Ama}",
];

beforeEach(() => {
  resetWorld();
  Object.assign(tables.hotels[0], {
    alert_whatsapp: `+${MANAGER}`, wifi_password: "not-a-real-one", room_service_menu: [{ category: "Meals", items: [{ name: "Jollof rice", price: 80 }] }],
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", worldFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("LIFECYCLE_CRON_ENABLED", "true");
  vi.stubEnv("CRON_SECRET", "s");
  vi.stubEnv("ABEIKU_REFERRAL_SECRET", "s");
  vi.stubEnv("WHATSAPP_APP_SECRET", "app");
  vi.stubEnv("BOT_TEST_PHONES", "");
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("HUB_INGEST_TOKEN", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const setSwitch = (on: boolean) => (tables.hotels[0].whatsapp_booking_bot_enabled = on);
const rowOf = (phone: string) => tables.bookings.find((b) => String(b.phone).replace(/\D/g, "") === phone)!;

it.each([false, true])("test phones set, hotel switch %s: the test phone gets the whole stay, the other guest nothing", async (on) => {
  setSwitch(on);
  vi.stubEnv("BOT_TEST_PHONES", "+233 24 000 0001, 15550001111");
  const got = await wholeStay();
  expect(got[TESTER]).toEqual(EXPERIENCE);
  expect(got[OTHER]).toEqual([]);
  expect(rowOf(TESTER)).toMatchObject({ breakfast_time: "08:00", breakfast_daily: true, dietary_needs: "no nuts please" });
  expect(rowOf(OTHER)).toMatchObject({ breakfast_time: null, dietary_needs: null });
  // Not even a "skipped" row for the other guest, and no alert about them.
  expect(new Set(tables.stay_messages.map((r) => r.booking_id))).toEqual(new Set([rowOf(TESTER).id]));
  expect(new Set(tables.guest_requests.map((r) => r.conversation_id)).size).toBe(1);
  expect(got[MANAGER].join("\n")).toMatch(/stay_guest_request: Ama Mensah \/ Entire House \/ .*Breakfast at 8 AM.*no nuts please[\s\S]*Order: 2 x Jollof/);
});

it("test phones not set and the switch off: nobody gets anything", async () => {
  setSwitch(false);
  expect(await wholeStay()).toEqual({ [TESTER]: [], [OTHER]: [], [MANAGER]: [] });
  expect(tables.stay_messages ?? []).toEqual([]);
});

it("test phones not set and the switch on: every guest", async () => {
  setSwitch(true);
  const got = await wholeStay();
  expect(got[TESTER]).toEqual(EXPERIENCE);
  expect(got[OTHER]).toEqual(EXPERIENCE);
});

it("without LIFECYCLE_CRON_ENABLED a test phone gets no scheduled message", async () => {
  setSwitch(false);
  vi.stubEnv("BOT_TEST_PHONES", TESTER);
  vi.stubEnv("LIFECYCLE_CRON_ENABLED", "");
  const got = await wholeStay();
  expect(got[TESTER].filter((m) => m.includes("{"))).toEqual([]);
  expect(got[OTHER]).toEqual([]);
  expect(tables.stay_messages ?? []).toEqual([]);
});
