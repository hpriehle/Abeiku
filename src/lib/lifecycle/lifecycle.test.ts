import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { booking, db, fakeFetch, meta, metaError, reset } from "./fake-db.test-helper";

vi.mock("@/lib/supabase/client", () => import("./fake-db.test-helper"));
const opsAlert = vi.fn(async () => {});
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: () => opsAlert() }));

const { GET } = await import("@/app/api/cron/lifecycle/route");
const { sendStayBooked } = await import("./index");
const { TEMPLATES } = await import("./stays");

const at = (iso: string) => vi.setSystemTime(new Date(`${iso}:00Z`));
const cron = async () => (await GET(new NextRequest("http://x/api/cron/lifecycle", { headers: { authorization: "Bearer s" } }))).json();
const sent = () => meta.sent.map((m) => (m.template as { name: string }).name);
const params = (i: number) =>
  (meta.sent[i].template as { components: { parameters: { text: string }[] }[] }).components[0].parameters.map((p) => p.text);
const rows = () => db.tables.stay_messages ?? [];

/** Runs the cron every 15 minutes (or `step`) and lists what went out: "MM-DD HH:MM name". */
async function runFrom(from: string, to: string, step = 15) {
  const out: string[] = [];
  for (let t = Date.parse(`${from}:00Z`); t <= Date.parse(`${to}:00Z`); t += step * 60_000) {
    vi.setSystemTime(t);
    const before = meta.sent.length;
    await cron();
    for (const name of sent().slice(before)) out.push(`${new Date(t).toISOString().slice(5, 16).replace("T", " ")} ${name}`);
  }
  return out;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  opsAlert.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.LIFECYCLE_CRON_ENABLED;
  delete process.env.CRON_SECRET;
});

describe("timing", { timeout: 30_000 }, () => {
  it("1 night: booked, tomorrow, breakfast with checkout, thanks", async () => {
    reset(booking());
    expect(await runFrom("2027-01-02T12:00", "2027-01-12T12:00", 60)).toEqual([
      "01-02 12:00 stay_booked",
      "01-07 10:00 stay_tomorrow",
      "01-08 18:00 stay_breakfast_checkout",
      "01-10 11:00 stay_thanks",
    ]);
    expect(params(0)).toEqual(["Ama", "Entire House", "Fri 8 to Sat 9 January"]);
    expect(params(1)).toEqual(["Ama"]);
    expect(meta.sent[0]).toMatchObject({ to: "233240000001", type: "template", template: { language: { code: "en" } } });
  });

  it("3 nights, no answer: breakfast asked every evening, with checkout on the last one", async () => {
    reset(booking({ check_in: "2027-01-30", check_out: "2027-02-02", rooms_count: 1 }));
    expect(await runFrom("2027-01-28T12:00", "2027-02-05T12:00", 60)).toEqual([
      "01-29 10:00 stay_tomorrow",
      "01-30 18:00 stay_breakfast",
      "01-31 18:00 stay_breakfast_next",
      "02-01 18:00 stay_breakfast_next_checkout",
      "02-03 11:00 stay_thanks",
    ]);
    // Paid on 2 January, long before the first run: recorded, not sent.
    expect(rows().find((r) => r.message === "booked")).toMatchObject({ status: "skipped", error: expect.stringContaining("too late") });
  });

  // What the guest answered on the first evening (4 nights, so two evenings in between).
  it.each([
    ["yes, every morning", { breakfast_daily: true, breakfast_daily_time: "08:00" }, ["01-11 18:00 stay_checkout"]],
    ["yes, then another time for one morning", { breakfast_daily: null, breakfast_daily_time: "08:00", breakfast_date: "2027-01-10" }, ["01-11 18:00 stay_checkout"]],
    ["no", { breakfast_daily: false }, ["01-09 18:00 stay_breakfast_next", "01-10 18:00 stay_breakfast_next", "01-11 18:00 stay_breakfast_next_checkout"]],
    ["a time, and nothing after", {}, ["01-09 18:00 stay_breakfast_next", "01-10 18:00 stay_breakfast_next", "01-11 18:00 stay_breakfast_next_checkout"]],
  ])("later evenings after: %s", async (_, answer, want) => {
    reset(booking({ check_out: "2027-01-12", breakfast_time: "08:00", breakfast_date: "2027-01-09", ...answer }));
    expect(await runFrom("2027-01-09T12:00", "2027-01-12T12:00", 60)).toEqual(want);
  });

  it("a morning they already gave a time for is not asked about", async () => {
    reset(booking({ check_out: "2027-01-11", breakfast_time: "09:00", breakfast_date: "2027-01-10", breakfast_daily: false }));
    expect(await runFrom("2027-01-09T12:00", "2027-01-09T23:00", 60)).toEqual([]);
    Object.assign(db.tables.bookings[0], { breakfast_date: "2027-01-11" });
    expect(await runFrom("2027-01-10T12:00", "2027-01-10T23:00", 60)).toEqual(["01-10 18:00 stay_checkout"]);
  });

  it("one message on the last evening, also when they say 'every morning' right after it", async () => {
    reset(booking({ check_out: "2027-01-10" }));
    expect(await runFrom("2027-01-09T17:45", "2027-01-09T18:00")).toEqual(["01-09 18:00 stay_breakfast_next_checkout"]);
    Object.assign(db.tables.bookings[0], { breakfast_daily: true, breakfast_daily_time: "08:00" });
    expect(await runFrom("2027-01-09T18:15", "2027-01-09T23:45")).toEqual([]);
  });

  it("booked after 10:00 the day before: directions right after stay_booked", async () => {
    reset(booking({ paid_at: "2027-01-07T20:05:00Z" }));
    expect(await runFrom("2027-01-07T20:00", "2027-01-08T12:00")).toEqual(["01-07 20:15 stay_booked", "01-07 20:15 stay_tomorrow"]);
  });

  it("booked on arrival day: stay_today, and breakfast at 18:00", async () => {
    reset(booking({ paid_at: "2027-01-08T09:00:00Z" }));
    expect(await runFrom("2027-01-08T09:00", "2027-01-08T20:00")).toEqual([
      "01-08 09:00 stay_booked", "01-08 09:00 stay_today", "01-08 18:00 stay_breakfast_checkout",
    ]);
  });

  it("sends up to 6 h late, then skips and says why", async () => {
    reset(booking());
    at("2027-01-07T16:00");
    await cron();
    expect(sent()).toEqual(["stay_tomorrow"]);
    reset(booking());
    at("2027-01-07T16:01");
    await cron();
    expect(sent()).toEqual([]);
    expect(rows().find((r) => r.message === "tomorrow")).toMatchObject({ status: "skipped", error: expect.stringContaining("due 2027-01-07T10:00") });
  });

  it("never says 'tomorrow' after midnight", async () => {
    reset(booking({ paid_at: "2027-01-07T23:00:00Z" }));
    at("2027-01-08T00:00");
    await cron();
    expect(sent()).toEqual(["stay_booked"]);
  });
});

describe("who gets them", () => {
  it.each([
    ["cancelled", { booking_status: "cancelled" }],
    ["refunded", { payment_status: "refunded" }],
    ["not paid", { payment_status: "unpaid" }],
    ["no phone", { phone: null }],
    ["Airbnb", { source: "airbnb" }],
    ["Google calendar", { source: "google_calendar" }],
  ])("nobody: %s", async (_, over) => {
    reset(booking(over));
    expect(await runFrom("2027-01-07T09:45", "2027-01-07T10:15")).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("a stay cancelled halfway gets nothing more", async () => {
    const b = booking();
    reset(b);
    at("2027-01-07T10:00");
    await cron();
    b.booking_status = "cancelled";
    expect(await runFrom("2027-01-08T17:45", "2027-01-08T18:15")).toEqual([]);
  });

  it("a multi-room booking is one guest", async () => {
    reset(booking({ booking_group_id: "g", source: null, rooms_count: 1 }), booking({ booking_group_id: "g", source: null, rooms_count: 1 }));
    at("2027-01-02T12:00");
    await cron();
    expect(sent()).toEqual(["stay_booked"]);
    expect(params(0)[1]).toBe("2 Rooms");
  });

  it("nothing while the flag or the hotel's bot switch is off", async () => {
    reset(booking());
    at("2027-01-07T10:00");
    db.tables.hotels[0].whatsapp_booking_bot_enabled = false;
    await cron();
    expect(await sendStayBooked("h1", db.tables.bookings[0].id as string)).toBeNull();
    db.tables.hotels[0].whatsapp_booking_bot_enabled = true;
    delete process.env.LIFECYCLE_CRON_ENABLED;
    await cron();
    expect(await sendStayBooked("h1", db.tables.bookings[0].id as string)).toBeNull();
    expect(meta.sent).toEqual([]);
  });
});

describe("once, and retried when refused", () => {
  it("two runs at the same moment send one message", async () => {
    reset(booking());
    at("2027-01-07T10:00");
    await Promise.all([cron(), cron(), cron()]);
    expect(sent()).toEqual(["stay_tomorrow"]);
  });

  it("a refused send is tried 3 times, and later messages wait for it", async () => {
    reset(booking({ paid_at: "2027-01-07T20:00:00Z" }));
    meta.answer = metaError(400, 132001);
    expect(await runFrom("2027-01-07T20:00", "2027-01-07T20:15")).toEqual(["01-07 20:00 stay_booked", "01-07 20:15 stay_booked"]);
    expect(rows()).toMatchObject([{ message: "booked", status: "failed", attempts: 2, error: "400 132001 refused" }]);
    meta.answer = null;
    expect(await runFrom("2027-01-07T20:30", "2027-01-07T21:00")).toEqual(["01-07 20:30 stay_booked", "01-07 20:30 stay_tomorrow"]);
  });

  it("gives up after 3 and raises an alert", async () => {
    reset(booking());
    meta.answer = metaError(500, 131000);
    expect(await runFrom("2027-01-07T10:00", "2027-01-07T12:00")).toHaveLength(3);
    expect(opsAlert).toHaveBeenCalledTimes(1);
  });

  it("no clear answer: recorded, never sent again", async () => {
    reset(booking());
    meta.answer = () => Promise.reject(new TypeError("fetch failed"));
    expect(await runFrom("2027-01-07T10:00", "2027-01-07T11:00")).toHaveLength(1);
    expect(rows().find((r) => r.message === "tomorrow")).toMatchObject({ status: "unconfirmed", error: "fetch failed" });
  });

  it("accepted by Meta but not delivered: sent again", async () => {
    reset(booking());
    at("2027-01-07T10:00");
    await cron();
    Object.assign(db.tables.chat_messages[0], { wa_status: "failed", wa_error: "131042: payment" });
    expect(await runFrom("2027-01-07T10:15", "2027-01-07T11:00")).toEqual(["01-07 10:15 stay_tomorrow"]);
  });
});

describe("sendStayBooked and the chat", () => {
  it("sends at once, is safe to repeat, and the cron adds nothing", async () => {
    const b = booking({ paid_at: null, created_at: "2027-01-01T00:00:00Z" });
    reset(b);
    at("2027-01-02T12:00");
    expect(await sendStayBooked("h1", b.id as string)).toMatchObject({ sent: { stay_booked: 1 } });
    await sendStayBooked("h1", b.id as string);
    await cron();
    expect(sent()).toEqual(["stay_booked"]);
  });

  it("is logged in the guest's chat as the bot, with its WhatsApp id", async () => {
    reset(booking());
    at("2027-01-07T10:00");
    await cron();
    expect(db.tables.conversations).toMatchObject([{ phone: "233240000001", guest_name: "Ama Mensah" }]);
    expect(db.tables.chat_messages).toMatchObject([
      { direction: "outbound", sender_type: "bot", message_type: "template", wa_message_id: "wamid.1", body: expect.stringContaining("Hi Ama, see you tomorrow at Aracuya.") },
    ]);
  });
});

it("no template tells the guest how to answer", () => {
  for (const text of Object.values(TEMPLATES)) expect(text).not.toMatch(/just reply|tell me here|reply (with|here|to)|stripe|paystack|\p{Extended_Pictographic}/iu);
});
