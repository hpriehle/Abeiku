import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hotel } from "@/lib/db";
import type { WhatsAppMessage } from "@/lib/whatsapp/types";
import { booking, db, fakeFetch, meta, metaError, reset } from "@/lib/lifecycle/fake-db.test-helper";

vi.mock("@/lib/supabase/client", () => import("@/lib/lifecycle/fake-db.test-helper"));
const opsAlert = vi.fn(async () => {});
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: (...a: unknown[]) => opsAlert(...(a as [])) }));

const { processInbound, storeEcho } = await import("@/lib/whatsapp/inbound");
const { recordMessage, messageStored } = await import("@/lib/whatsapp/chat-logger");
const { getConversation, upsertConversation } = await import("@/lib/db");
const { inboxPeople, setBotQuiet } = await import("./chats");
const { sendDueAlerts } = await import("./alerts");

const GUEST = "233240000001";
const MEALS = [{ category: "Meals", items: [{ name: "Jollof rice", price: 80 }, { name: "Grilled fish", price: 120 }] }];
const hotel = () => db.tables.hotels[0] as unknown as Hotel;
const at = (iso: string) => vi.setSystemTime(new Date(`${iso}Z`));
const later = (min: number) => vi.setSystemTime(Date.now() + min * 60_000);

const bot = vi.fn(async (): Promise<{ kind: "needs_person"; reason: string } | void> => {});
const deps = {
  determineGuestState: async () => "lead" as const,
  getConversation,
  upsertConversation,
  recordMessage,
  messageStored,
  handleMessage: bot,
  markAsRead: vi.fn(async () => {}),
};
let n = 0;
const send = (m: Partial<WhatsAppMessage> | string, from = GUEST) =>
  processInbound(deps, hotel(), { from, id: `wamid.in${++n}`, timestamp: "0", type: "text", ...(typeof m === "string" ? { text: { body: m } } : m) } as WhatsAppMessage, from, "Ama");
const chat = (phone = GUEST) => db.tables.conversations.find((c) => c.phone === phone)!;
const person = async (via: string, phone = GUEST) =>
  recordMessage({ hotelId: "h1", conversationId: chat(phone).id as string, phone, direction: "outbound", messageType: "admin_reply", body: "Hi", waMessageId: `wamid.${via}`, senderType: "admin", senderName: via });
const people = async (phone = GUEST) => (await inboxPeople(hotel())).chats[chat(phone).id as string];
const texts = () => meta.sent.filter((m) => m.type === "text").map((m) => (m.text as { body: string }).body);
const alerts = () =>
  meta.sent
    .filter((m) => m.type === "template")
    .map((m) => {
      const t = m.template as { name: string; components: { parameters: { text: string }[] }[] };
      return [m.to, t.name, ...t.components[0].parameters.map((p) => p.text)];
    });

/** 2027-01-08 to 01-10 unless told otherwise. */
function start(...bookings: Record<string, unknown>[]) {
  reset(...bookings.map((b) => booking({ check_out: "2027-01-10", rooms_count: 2, ...b })));
  Object.assign(db.tables.hotels[0], { alert_whatsapp: "+233550000001, +15550000002", room_service_menu: MEALS });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  bot.mockReset();
  opsAlert.mockClear();
  deps.markAsRead.mockClear();
  at("2027-01-08T18:10:00");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.LIFECYCLE_CRON_ENABLED;
  delete process.env.BOT_TEST_PHONES;
});

describe("the bot is quiet when a person replies", () => {
  it.each(["me@hotel.test", "Siteboard"])("%s: store only for 12 hours after the last reply, then it answers again", async (via) => {
    start();
    await send("Do you have a pool?");
    expect(bot).toHaveBeenCalledTimes(1);
    await person(via);
    later(60);
    await person(`${via}2`);
    later(11.9 * 60);
    expect(await send("And parking?")).toBe("stored");
    expect(bot).toHaveBeenCalledTimes(1);
    expect(deps.markAsRead).toHaveBeenCalledTimes(1);
    expect(db.tables.chat_messages.filter((m) => m.direction === "inbound")).toHaveLength(2);
    expect(await people()).toMatchObject({ needsPerson: true, quietUntil: expect.any(String) });
    later(10);
    await send("Hello?");
    expect(bot).toHaveBeenCalledTimes(2);
  });

  it("a reply typed in the WhatsApp Business app counts; an echo of the bot's own message and a bot message don't", async () => {
    start();
    await send("Hi");
    const echo = (id: string) => storeEcho({ ...deps, messageStored: async () => false }, "h1", { from: "233", to: GUEST, id, timestamp: "0", type: "text", text: { body: "x" } } as WhatsAppMessage & { to: string });
    // The echo arrives before our own row is written.
    await echo("wamid.bot1");
    await recordMessage({ hotelId: "h1", conversationId: chat().id as string, phone: GUEST, direction: "outbound", messageType: "text", body: "x", waMessageId: "wamid.bot1", senderType: "bot" });
    await send("Rooms?");
    expect(bot).toHaveBeenCalledTimes(2);
    await echo("wamid.phone");
    await send("Rooms please?");
    expect(bot).toHaveBeenCalledTimes(2);
  });

  it("the buttons: silence by hand, let the bot answer, and a later reply quiets it again", async () => {
    start();
    await send("Hi");
    const id = chat().id as string;
    await setBotQuiet("h1", id, true);
    await send("One");
    expect(bot).toHaveBeenCalledTimes(1);
    later(1);
    await person("Siteboard");
    later(1);
    expect(await setBotQuiet("h1", id, false)).toBe(true);
    expect((await people())?.quietUntil ?? null).toBeNull();
    await send("Two");
    expect(bot).toHaveBeenCalledTimes(2);
    later(1);
    await person("Siteboard2");
    await send("Three");
    expect(bot).toHaveBeenCalledTimes(2);
    expect(await setBotQuiet("other-hotel", id, true)).toBe(false);
  });

  it("a staying guest in a quiet chat: no stay answer and no alert, only the mark; a thanks is no question", async () => {
    start({});
    await send("8 AM, no nuts");
    later(1);
    await person("Siteboard");
    later(5);
    meta.sent = [];
    db.tables.guest_requests = [];
    await send("Thank you so much!");
    expect((await people()).needsPerson).toBe(false);
    await send("The shower is broken");
    expect(meta.sent).toEqual([]);
    expect(db.tables.guest_requests).toEqual([]);
    expect(await people()).toMatchObject({ list: "now", needsPerson: true });
  });
});

describe("order for a message with the bot on", () => {
  it("still asking: the bot; its needs_person marks the inbox only", async () => {
    start({ payment_status: "unpaid" });
    bot.mockResolvedValue({ kind: "needs_person", reason: "Asks for a discount" });
    await send("Can I get a discount?");
    expect(await people()).toMatchObject({ list: null, needsPerson: true, reason: "Asks for a discount" });
    expect(db.tables.guest_requests ?? []).toEqual([]);
    later(5);
    await sendDueAlerts();
    expect(alerts()).toEqual([]);
    later(1);
    await person("Siteboard");
    expect((await people()).needsPerson).toBe(false);
    expect(chat().needs_person_at).toBeNull();
  });

  it("booked: the stay module first; what nobody understood goes to a person, without the bot", async () => {
    start({});
    await send("breakfast at 8 AM tomorrow please");
    later(3);
    await sendDueAlerts();
    meta.sent = [];
    const lost = ["2 jollof rice no pepper please", "I'd like the tilapia and a coke", "Can we get more towels?", "Is there parking at the hotel?", "Can you help us arrange a taxi from the airport?"];
    for (const text of lost) {
      await send(text);
      expect(await people()).toMatchObject({ needsPerson: true });
    }
    expect(bot).not.toHaveBeenCalled();
    expect(texts()).toEqual(lost.map(() => "A person from our team will answer you here."));
    expect(db.tables.guest_requests.slice(1).map((r) => r.request)).toEqual(lost.map((t) => `Asks: "${t}"`));
    later(3);
    await sendDueAlerts();
    expect(alerts()).toHaveLength(2); // one alert, two numbers
  });

  it("booked: a hello, a tap and an answer to the booking bot's question stay with the booking bot", async () => {
    start({});
    bot.mockResolvedValue({ kind: "needs_person", reason: "Asks for a group price" });
    await send("Hello!");
    await send({ type: "interactive", text: undefined, interactive: { type: "button_reply", button_reply: { id: "book_now", title: "Book Now" } } });
    expect(bot).toHaveBeenCalledTimes(2);
    expect(db.tables.guest_requests.map((r) => r.request)).toEqual(["Asks for a group price", "Asks for a group price"]);

    chat().step = "date_selection";
    const asks = () => recordMessage({ hotelId: "h1", conversationId: chat().id as string, phone: GUEST, direction: "outbound", messageType: "text", body: "Which dates?", senderType: "bot", step: "idle" });
    await asks();
    await send("from 3 to 5 February 2027");
    expect(bot).toHaveBeenCalledTimes(3);
    later(1);
    await send("Can we get 2 more towels?");
    later(1);
    await send("more towels"); // the last answer was ours, not the bot's question
    expect(bot).toHaveBeenCalledTimes(3);
    await asks();
    later(31);
    await send("more towels"); // an old question
    expect(bot).toHaveBeenCalledTimes(3);
  });

  it("a webhook delivered twice is answered once", async () => {
    start({});
    const twice = { id: "wamid.same", text: { body: "2 jollof please" } };
    await send(twice);
    await send(twice);
    expect(texts()).toEqual(["We have your order: 2 x Jollof rice (GHS 160), total GHS 160."]);
    expect(db.tables.guest_requests).toHaveLength(1);
  });

  it("the bot fails: the guest is not lost", async () => {
    start({});
    bot.mockRejectedValue(new Error("AI down"));
    await expect(send("Hello")).rejects.toThrow("AI down");
    expect(await people()).toMatchObject({ needsPerson: true });
    expect(db.tables.guest_requests).toHaveLength(1);
  });

  it("cannot see if a person replied: quiet, and the message is stored", async () => {
    start({});
    await send("Hi");
    const { supabase } = await import("@/lib/supabase/client");
    const from = supabase.from.bind(supabase);
    vi.spyOn(supabase, "from").mockImplementation(((t: string) => {
      const q = from(t as never) as unknown as { in: () => unknown };
      if (t === "chat_messages") q.in = () => { throw new Error("db down"); };
      return q;
    }) as never);
    bot.mockClear();
    expect(await send("2 jollof please")).toBe("stored");
    expect(bot).not.toHaveBeenCalled();
    expect(db.tables.chat_messages.filter((m) => m.direction === "inbound")).toHaveLength(2);
  });
});

describe("BOT_TEST_PHONES", () => {
  it("the bot works only for those phones, with the hotel's switch off or on", async () => {
    process.env.BOT_TEST_PHONES = "+233 24 000 0001, 15550001111";
    for (const on of [false, true]) {
      start({}, { phone: "233240000009" });
      hotel().whatsapp_booking_bot_enabled = on;
      await send("2 jollof please");
      expect(texts()).toHaveLength(1);
      expect(await send("2 jollof please", "233240000009")).toBe("stored");
      expect(texts()).toHaveLength(1);
      expect((await inboxPeople(hotel())).bot).toEqual({ on: false, phones: [GUEST, "15550001111"] });
    }
    expect(bot).not.toHaveBeenCalled();
  });

  it("not set and the switch off: stored, never answered, no alert", async () => {
    start({});
    hotel().whatsapp_booking_bot_enabled = false;
    expect(await send("2 jollof please")).toBe("stored");
    expect(meta.sent).toEqual([]);
    expect(db.tables.guest_requests ?? []).toEqual([]);
    expect((await people()).needsPerson).toBe(true);
  });
});

describe("guest info", () => {
  it("wifi with its name from check-in day; before that, or when empty, a person", async () => {
    start({});
    Object.assign(hotel(), { wifi_name: "MadeUpNet", wifi_password: "not-a-real-one" });
    await send("What's the wifi password?");
    expect(texts()[0]).toBe("The wifi password is not-a-real-one\nNetwork: MadeUpNet");
    at("2027-01-07T12:00:00");
    await send("What's the wifi password?");
    expect(texts()[1]).toBe("A person from our team will answer you here.");
    at("2027-01-08T19:00:00");
    hotel().wifi_password = null;
    await send("What's the wifi password?");
    expect(texts()[2]).toBe("A person from our team will answer you here.");
    expect(db.tables.guest_requests).toHaveLength(2);
    // Still asking, or checked out: the bot, which has no wifi.
    Object.assign(hotel(), { wifi_password: "not-a-real-one" });
    db.tables.bookings[0].booking_status = "checked_out";
    await send("What's the wifi password?");
    expect(texts()).toHaveLength(3);
    expect(bot).toHaveBeenCalledTimes(1);
  });

  it("breakfast hours and house notes as written; empty = a person", async () => {
    start({});
    await send("Hi, what time is breakfast?");
    expect(texts()).toEqual(["A person from our team will answer you here."]);
    Object.assign(hotel(), { breakfast_hours: "from 7 to 10 AM", house_notes: "Quiet after 10 PM." });
    await send("Hi, what time is breakfast?");
    await send("What are the house rules?");
    expect(texts().slice(1)).toEqual(["Breakfast is from 7 to 10 AM.", "Quiet after 10 PM."]);
    expect(db.tables.guest_requests).toHaveLength(1);
  });

  it("a problem or a photo goes to a person without the bot", async () => {
    start({});
    await send("The AC is not working");
    await send({ type: "image" });
    expect(bot).not.toHaveBeenCalled();
    expect(db.tables.guest_requests.map((r) => r.request)).toEqual(['Asks: "The AC is not working"', "Sent: Photo"]);
  });
});

describe("the manager's alert", () => {
  it("messages within 2 minutes are one alert, to every number, once", async () => {
    start({});
    await send("breakfast at 8 AM tomorrow please");
    later(1);
    await send("no nuts please");
    await sendDueAlerts();
    expect(alerts()).toEqual([]);
    later(1);
    expect(await sendDueAlerts()).toEqual({ sent: 1, failed: 0 });
    expect(alerts().map((a) => a[0])).toEqual(["233550000001", "15550000002"]);
    expect(alerts()[0].slice(1, 4)).toEqual(["stay_guest_request", "Ama Mensah", "2 Rooms"]);
    expect(alerts()[0][4]).toMatch(/^Breakfast at 8 AM on Sat 9 January; .*nuts/i);
    later(5);
    await sendDueAlerts();
    expect(alerts()).toHaveLength(2);
    expect(db.tables.alert_deliveries.map((d) => [d.kind, d.status])).toEqual([["guest_request", "sent"], ["guest_request", "sent"]]);
  });

  it("refused by Meta: shown in the inbox until a person replies, not sent again", async () => {
    start({});
    await send("breakfast at 8 AM tomorrow please");
    expect((await people()).needsPerson).toBe(false);
    meta.answer = metaError(400, 131042);
    later(2);
    expect(await sendDueAlerts()).toEqual({ sent: 0, failed: 1 });
    expect(await people()).toMatchObject({ needsPerson: true, alertFailed: "Breakfast at 8 AM on Sat 9 January" });
    const sends = meta.sent.length;
    later(2);
    await sendDueAlerts();
    expect(meta.sent).toHaveLength(sends);
    await person("Siteboard");
    expect(await people()).toMatchObject({ needsPerson: false, alertFailed: null });
  });

  it("accepted by Meta and failed later (status webhook) shows too; so does no number at all", async () => {
    start({});
    await send("breakfast at 8 AM tomorrow please");
    later(2);
    await sendDueAlerts();
    expect((await people()).alertFailed).toBeNull();
    db.tables.alert_deliveries[1].status = "failed";
    expect((await people()).alertFailed).toMatch(/^Breakfast/);

    start({});
    Object.assign(hotel(), { alert_whatsapp: null });
    await send("breakfast at 8 AM tomorrow please");
    later(2);
    expect(await sendDueAlerts()).toEqual({ sent: 0, failed: 1 });
    expect((await people()).alertFailed).toMatch(/^Breakfast/);
  });

  it("a run that died half way is shown as failed, never sent twice", async () => {
    start({});
    await send("breakfast at 8 AM tomorrow please");
    Object.assign(db.tables.guest_requests[0], { status: "sending", claimed_at: new Date().toISOString() });
    later(5);
    await sendDueAlerts();
    expect(db.tables.guest_requests[0].status).toBe("sending");
    later(6);
    await sendDueAlerts();
    expect(db.tables.guest_requests[0].status).toBe("failed");
    expect(alerts()).toEqual([]);
  });
});

describe("the inbox lists", () => {
  it("staying now (checkout day included), booked, and pinned however old", async () => {
    start(
      { check_in: "2027-01-06", check_out: "2027-01-08" },
      { phone: "233240000002", check_in: "2027-01-15", check_out: "2027-01-17" },
      { phone: "233240000003", payment_status: "unpaid" },
      { phone: "233240000004", booking_status: "cancelled" },
    );
    hotel().whatsapp_booking_bot_enabled = false;
    const phones = [GUEST, "233240000002", "233240000003", "233240000004"];
    for (const p of phones) await send("ok", p);
    const view = await inboxPeople(hotel());
    expect(phones.map((p) => view.chats[chat(p).id as string]?.list ?? null)).toEqual(["now", "booked", null, null]);
    expect((await people()).stay).toBe("2 Rooms · Wed 6 to Fri 8 January");
    expect(view.pinned.map((c) => c.phone)).toEqual(phones.slice(0, 2));
  });
});
