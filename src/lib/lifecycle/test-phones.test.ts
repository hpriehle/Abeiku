// A whole stay through the real routes (paid report, crons, signed webhook) with BOT_TEST_PHONES.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { signBody } from "@/lib/whatsapp/signature";
import { HOTEL_ID, meta, paidReport, pay, resetWorld, shown, site, SITE_SECRET, tables, worldFetch } from "@/lib/site-booking/fake-world.test-helper";

vi.mock("@/lib/alerts", () => ({ alertBookingIds: async () => {} }));
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: async () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); } }));
vi.mock("@/lib/payments/paystack", () => ({ verifyTransaction: async () => ({ status: true }) }));
vi.stubEnv("SUPABASE_URL", "http://db.test");
vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");

const { POST: report } = await import("@/app/api/public/referral/[hotelSlug]/booking/route");
const { GET: lifecycle } = await import("@/app/api/cron/lifecycle/route");
const { POST: guestAlerts } = await import("@/app/api/cron/guest-alerts/route");
const { POST: pickDates } = await import("@/app/api/booking/dates/route");
const { default: DatePage } = await import("@/app/booking/dates/page");
const { default: PaymentPage } = await import("@/app/booking/payment-callback/page");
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

const say = (from: string, body: string) => receive(from, { type: "text", text: { body } });
/** Taps the newest button with this title. */
const tap = (from: string, title: string) => {
  const buttons = meta.sent.flatMap((m) => (m.interactive as { action: { buttons?: { reply: { id: string; title: string } }[] } } | undefined)?.action.buttons ?? []);
  return receive(from, { type: "interactive", interactive: { type: "button_reply", button_reply: buttons.findLast((b) => b.reply.title === title)!.reply } });
};
async function receive(from: string, message: object) {
  const payload = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "W", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1", phone_number_id: "PNID" }, contacts: [{ profile: { name: "Ama" }, wa_id: from }], messages: [{ from, id: `wamid.in${++seq}`, timestamp: "1", ...message }] } }] }],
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

const cronAt = async (iso: string) => {
  vi.setSystemTime(new Date(`${iso}Z`));
  await lifecycle(new NextRequest("https://x/", { headers: auth }));
};
const since = (n: number) => meta.sent.slice(n).map(shown);

it("the choose-dates link and the payment page work for a test phone only, with the switch off", async () => {
  setSwitch(false);
  vi.stubEnv("BOT_TEST_PHONES", TESTER);
  vi.stubEnv("ARACUYA_BOT_URL", "https://site.test");
  vi.stubEnv("BOT_API_SECRET", SITE_SECRET);
  vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
  const page = (phone?: string) => DatePage({ searchParams: Promise.resolve({ hotel: "aracuya", phone, guests: "1" }) });
  const pick = async (phone: string) =>
    (await pickDates(new NextRequest("https://x/", { method: "POST", body: JSON.stringify({ hotel: "aracuya", phone, checkIn: "2027-01-08", checkOut: "2027-01-10", guests: 1 }) }))).status;

  await say(TESTER, "I want to book");
  expect(since(0).at(-1)).toContain(`/booking/dates?hotel=aracuya&phone=${TESTER}`);
  expect(await page(TESTER)).toBeTruthy();
  expect(await pick(TESTER)).toBe(200);
  expect(since(0).at(-1)).toBe("How many guests will stay Fri 8 to Sun 10 January?");

  tables.payments = [TESTER, OTHER].map((phone) => ({ hotel_id: HOTEL_ID, phone, paystack_reference: phone }));
  const callback = (ref: string) => PaymentPage({ searchParams: Promise.resolve({ ref }) });
  expect(await callback(TESTER)).toBeTruthy();
  for (const on of [false, true]) {
    setSwitch(on);
    await expect(page(OTHER)).rejects.toThrow("to /widget/aracuya");
    await expect(page()).rejects.toThrow("to /widget/aracuya");
    await expect(callback(OTHER)).rejects.toThrow("to /widget/aracuya");
    expect(await pick(OTHER)).toBe(403);
  }
  vi.stubEnv("BOT_TEST_PHONES", "");
  expect(await page(OTHER)).toBeTruthy();
});

/** Booked and paid in the chat, stayed without a word, thanks sent on 01-11 at 11:00. */
async function stayed() {
  setSwitch(false);
  vi.stubEnv("BOT_TEST_PHONES", TESTER);
  vi.stubEnv("ARACUYA_BOT_URL", "https://site.test");
  vi.stubEnv("BOT_API_SECRET", SITE_SECRET);
  vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
  await say(TESTER, "I'd like to book 8 to 10 January");
  await say(TESTER, "2");
  await tap(TESTER, "Entire House");
  await say(TESTER, "Ama Mensah");
  await tap(TESTER, "Yes");
  await tap(TESTER, "MoMo or Ghana card");
  const b = pay(site.bookings[0].bookingId);
  await report(new NextRequest("https://x/", { method: "POST", headers: auth, body: JSON.stringify(paidReport(b)) }), { params: Promise.resolve({ hotelSlug: "aracuya" }) });
  await cronAt("2027-01-11T11:00:00");
  expect(since(0).at(-1)).toBe("{stay_thanks: Ama}");
  vi.setSystemTime(new Date("2027-01-11T11:05:00Z"));
  return meta.sent.length;
}
const requests = () => (tables.guest_requests ?? []).map((r) => r.request);

it("the answer to the thanks message is thanked and reaches the manager; no payment notice", async () => {
  const from = await stayed();
  await say(TESTER, "It was lovely, but the shower was a bit cold");
  await say(TESTER, "And the pillows were too soft");
  await say(TESTER, "Can you send me an invoice?");
  await say(TESTER, "Thank you!");
  const FEEDBACK = "Thank you for telling us. We've passed it on to our team.";
  expect(since(from)).toEqual([FEEDBACK, FEEDBACK, "A person from our team will answer you here.", "Thank you. We hope to see you again."]);
  expect(requests()).toEqual(['After the stay: "It was lovely, but the shower was a bit cold"', 'After the stay: "And the pillows were too soft"', 'Asks: "Can you send me an invoice?"']);
  expect(tables.conversations[0].needs_person_at).toBeTruthy();
});

it.each(["No, everything was perfect", "No thank you", "👍"])("after the thanks message: %s", async (text) => {
  const from = await stayed();
  await say(TESTER, text);
  expect(since(from)).toHaveLength(1);
  expect(since(from)[0]).toMatch(/^Thank you/);
});

it("they want to book again: the booking bot, without the old payment", async () => {
  const from = await stayed();
  await say(TESTER, "Can I book again for 5 to 7 February?");
  await say(TESTER, "2");
  expect(since(from).join("\n")).toContain("Fri 5 to Sun 7 February");
  expect(since(from).join("\n")).not.toMatch(/payment has arrived|you're booked|passed it on/);
  expect(requests()).toEqual([]);
});

it("one answer to an order and to a problem, during the stay", async () => {
  setSwitch(false);
  vi.stubEnv("BOT_TEST_PHONES", TESTER);
  vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
  await paid("A", TESTER);
  await cronAt("2027-01-08T18:00:00");
  const from = meta.sent.length;
  await say(TESTER, "2 jollof please");
  await say(TESTER, "The shower is broken");
  await cronAt("2027-01-09T18:00:00");
  // The breakfast question was never answered, so this evening's message asks for it.
  expect(since(from)).toEqual(["We have your order: 2 x Jollof rice (GHS 160), total GHS 160.", "A person from our team will answer you here.", "{stay_breakfast_next_checkout: Ama}"]);
  expect(rowOf(TESTER).dietary_needs).toBeNull();
});
