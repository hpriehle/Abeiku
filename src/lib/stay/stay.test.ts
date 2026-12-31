import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hotel } from "@/lib/db";
import type { WhatsAppMessage } from "@/lib/whatsapp/types";
import { booking, db, fakeFetch, HOTEL, meta, metaError, reset } from "@/lib/lifecycle/fake-db.test-helper";

vi.mock("@/lib/supabase/client", () => import("@/lib/lifecycle/fake-db.test-helper"));
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: async () => {} }));
const { handleStayMessage } = await import("./index");

const at = (iso: string) => vi.setSystemTime(new Date(`${iso}:00Z`));
const message = (m: Partial<WhatsAppMessage>) => ({ from: "233240000001", id: "in", timestamp: "0", type: "text", ...m }) as WhatsAppMessage;
const say = (body: string, hotel: object = HOTEL) => handleStayMessage(hotel as Hotel, "233240000001", message({ text: { body } }));
/** A template's quick reply. */
const press = (text: string) => handleStayMessage(HOTEL as unknown as Hotel, "233240000001", message({ type: "button", button: { text, payload: text } }));
/** One of our own buttons. */
const tap = (id: string, title: string) =>
  handleStayMessage(HOTEL as unknown as Hotel, "233240000001", message({ type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } }));
const answers = () =>
  meta.sent.map((m) => {
    const i = m.interactive as { body: { text: string }; action: { buttons: { reply: { title: string } }[] } } | undefined;
    return i ? `${i.body.text} [${i.action.buttons.map((b) => b.reply.title).join("|")}]` : (m.text as { body: string }).body;
  });
const row = () => db.tables.bookings[0];

/** The stay with this message as the last one we sent. */
function asked(slot: string, over = {}) {
  reset(booking(over));
  db.tables.stay_messages = [{ stay_key: row().id, message: slot, status: "sent", created_at: "2027-01-07T10:00:00Z" }];
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  at("2027-01-08T18:10");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.LIFECYCLE_CRON_ENABLED;
});

describe("breakfast", () => {
  it("1 night: a button is stored and answered, no second question", async () => {
    asked("breakfast");
    expect(await press("8 AM")).toEqual({ status: "handled", request: { guest: "Ama Mensah", room: "Entire House", text: "Breakfast at 8 AM on Sat 9 January" } });
    expect(row()).toMatchObject({ breakfast_time: "08:00", breakfast_date: "2027-01-09", breakfast_daily: null });
    expect(answers()).toEqual(["Breakfast is at 8 AM tomorrow."]);
    expect(db.tables.chat_messages).toMatchObject([{ sender_type: "bot", wa_message_id: "wamid.1" }]);
  });

  it("3 nights: asks once whether it is the same every morning", async () => {
    asked("breakfast", { check_out: "2027-01-11" });
    await press("7 AM");
    expect(await tap("stay_daily_yes", "Yes")).toMatchObject({ request: { text: "Breakfast at 7 AM every morning" } });
    expect(row()).toMatchObject({ breakfast_time: "07:00", breakfast_daily: true });
    at("2027-01-09T18:00");
    await say("breakfast at 9 tomorrow please");
    // One other morning: 7 AM stays the time for the rest, and "ok" is not a new "every morning".
    await say("ok thanks");
    expect(row()).toMatchObject({ breakfast_time: "09:00", breakfast_date: "2027-01-10", breakfast_daily: null, breakfast_daily_time: "07:00" });
    expect(answers()).toEqual([
      "Breakfast is at 7 AM tomorrow. Same time every morning? [Yes|No]",
      "Breakfast is at 7 AM every morning.",
      "Breakfast is at 9 AM tomorrow.",
    ]);
  });

  it("a typed 'no' answers the question asked last", async () => {
    asked("breakfast", { check_out: "2027-01-11" });
    await say("8");
    await say("No");
    expect(row()).toMatchObject({ breakfast_daily: false, dietary_needs: null });
  });

  it("time and diet together; a later 'none' or second need never drops an allergy", async () => {
    asked("breakfast");
    expect(await say("8:30, allergic to nuts")).toMatchObject({ request: { text: `Breakfast at 8:30 AM on Sat 9 January, diet: "allergic to nuts"` } });
    expect(answers()).toEqual(["Breakfast is at 8:30 AM tomorrow, and we've noted \"allergic to nuts\"."]);
    await say("no eggs");
    await say("no allergies");
    expect(row().dietary_needs).toBe("allergic to nuts; no eggs");
  });

  it.each(["No breakfast please", "I don't eat breakfast"])("no breakfast wanted (%s): a person hears it, nothing is stored or asked", async (text) => {
    asked("breakfast", { check_out: "2027-01-11" });
    expect(await say(text)).toMatchObject({ status: "needs_person", request: { text: `Asks: "${text}"` } });
    expect(row()).toMatchObject({ breakfast_time: null, dietary_needs: null });
    expect(meta.sent).toEqual([]);
  });

  it("nothing they can't eat is no dietary need", async () => {
    asked("breakfast", { check_out: "2027-01-11" });
    expect(await say("There's nothing we can't eat, 8 please")).toMatchObject({ status: "handled", request: { text: "Breakfast at 8 AM on Sat 9 January, no dietary needs" } });
    expect(row()).toMatchObject({ breakfast_time: "08:00", dietary_needs: "" });
    expect(answers()).toEqual(["Breakfast is at 8 AM tomorrow. Same time every morning? [Yes|No]"]);
  });

  it("a food limit we can't read goes to a person in full, with the time kept", async () => {
    asked("breakfast");
    expect(await say("8am, my son can't have kiwi")).toMatchObject({
      status: "needs_person",
      request: { text: `Breakfast at 8 AM on Sat 9 January, diet to check: "8am, my son can't have kiwi"` },
    });
    expect(row()).toMatchObject({ breakfast_time: "08:00", dietary_needs: "my son can't have kiwi" });
    expect(answers()).toEqual([`Breakfast is at 8 AM tomorrow, and we've noted "my son can't have kiwi".`]);
    at("2027-01-09T12:00"); // too late for a breakfast, not for an allergy
    expect(await say("9am, allergic to nuts")).toMatchObject({ status: "needs_person", request: { text: `Asks: "9am, allergic to nuts"` } });
  });

  it("diet without a time: asks for the time", async () => {
    asked("breakfast");
    await say("We are vegetarian");
    await say("nothing");
    expect(answers()).toEqual([
      "We've noted \"We are vegetarian\". What time would you like breakfast tomorrow? [7 AM|8 AM|9 AM]",
      "What time would you like breakfast tomorrow? [7 AM|8 AM|9 AM]",
    ]);
  });

  it.each([
    ["8am, no kiwi", "no kiwi", "08:00", `Breakfast is at 8 AM tomorrow, and we've noted "no kiwi".`],
    ["veg only", "veg only", null, `We've noted "veg only".`],
  ])("a food we don't know is kept, told to a person and answered: %s", async (text, diet, time, answer) => {
    asked("breakfast");
    expect(await say(text)).toMatchObject({ status: "needs_person", request: { text: expect.stringMatching(new RegExp(`diet to check: "${text}"$`, "i")) } });
    expect(row()).toMatchObject({ dietary_needs: diet, breakfast_time: time });
    expect(answers()).toEqual([answer]);
  });

  it("too long to quote: says it is noted, and keeps every word", async () => {
    asked("breakfast");
    const text = `We don't eat pork, beef, goat, lamb, ${"shrimps, prawns, crab, lobster, ".repeat(4)}eggs`;
    await say(text);
    expect(row().dietary_needs).toBe(text);
    expect(answers()[0]).toMatch(/^We've noted what you wrote about food\. What time/);
  });

  it("a later evening's question: a bare no is no breakfast, not 'no dietary needs'; a time is for that morning", async () => {
    asked("breakfast_2027-01-10", { check_out: "2027-01-11", breakfast_time: "08:00", breakfast_date: "2027-01-09", breakfast_daily: false, breakfast_daily_asked_at: "2027-01-08T18:10:00Z" });
    Object.assign(db.tables.stay_messages[0], { template: "stay_breakfast_next", created_at: "2027-01-09T18:00:00Z" });
    at("2027-01-09T18:10");
    expect(await say("No")).toMatchObject({ status: "needs_person", request: { text: `Asks: "No"` } });
    expect(row()).toMatchObject({ dietary_needs: null, breakfast_daily: false });
    await press("9 AM");
    expect(row()).toMatchObject({ breakfast_time: "09:00", breakfast_date: "2027-01-10" });
    expect(answers()).toEqual(["Breakfast is at 9 AM tomorrow."]);
  });

  it("typed at 6 in the morning means today; after the last breakfast it is not handled", async () => {
    asked("breakfast");
    at("2027-01-09T06:00");
    expect(await say("8am")).toMatchObject({ request: { text: "Breakfast at 8 AM on Sat 9 January" } });
    expect(answers()).toEqual(["Breakfast is at 8 AM today."]);
    at("2027-01-09T10:00");
    expect(await say("9am")).toEqual({ status: "not_handled" });
  });
});

it("arrival time", async () => {
  asked("tomorrow");
  at("2027-01-07T12:00");
  expect(await say("around 5pm")).toMatchObject({ request: { text: "Arrives around 5 PM" } });
  await say("11am");
  expect(row().arrival_time).toBe("11 AM");
  expect(answers()).toEqual(["See you around 5 PM.", "Noted, you arrive around 11 AM, and check-in is from 3 PM."]);
});

describe("wifi and meals come from the hotel's settings", () => {
  it("missing: needs a person, nothing is sent", async () => {
    asked("breakfast");
    expect(await say("What's the wifi password?")).toEqual({
      status: "needs_person",
      request: { guest: "Ama Mensah", room: "Entire House", text: `Asks: "What's the wifi password?"` },
    });
    expect(await say("What is on the menu?")).toMatchObject({ status: "needs_person" });
    expect(meta.sent).toEqual([]);
  });

  it("known: answered, but the password only from arrival day", async () => {
    asked("breakfast");
    const hotel = { ...HOTEL, wifi_password: "sea-breeze", room_service_menu: [{ category: "Lunch", items: [{ name: "Jollof", price: 40 }] }] };
    expect(await say("wifi password please", hotel)).toEqual({ status: "handled" });
    await say("What is on the menu?", hotel);
    expect(answers()).toEqual(["The wifi password is sea-breeze", "We have Jollof (GHS 40)."]);
    at("2027-01-05T10:00");
    expect(await say("Do you have wifi?", hotel)).toMatchObject({ status: "needs_person" });
  });

  it("a clear diet is not 'to check' because of the wifi question next to it", async () => {
    asked("breakfast");
    expect(await say("8am, no nuts. Wifi password?")).toMatchObject({
      request: { text: `Breakfast at 8 AM on Sat 9 January, diet: "no nuts", asks: "8am, no nuts. Wifi password?"` },
    });
  });

  it("keeps the breakfast time when only the rest needs a person", async () => {
    asked("breakfast");
    expect(await say("8am. What is the wifi password?")).toMatchObject({
      status: "needs_person",
      request: { text: `Breakfast at 8 AM on Sat 9 January, asks: "8am. What is the wifi password?"` },
    });
    expect(row().breakfast_time).toBe("08:00");
  });
});

describe("not handled", () => {
  it.each([
    ["not understood", {}, "The shower is broken"],
    ["not paid", { payment_status: "unpaid" }, "8am"],
    ["cancelled", { booking_status: "cancelled" }, "8am"],
    ["left already", { check_in: "2027-01-01", check_out: "2027-01-02" }, "8am"],
    ["someone else", { phone: "+233240000002" }, "8am"],
  ])("%s", async (_, over, text) => {
    asked("breakfast", over);
    expect(await say(text)).toEqual({ status: "not_handled" });
    expect(meta.sent).toEqual([]);
  });

  it("'no' after the checkout message is not a diet", async () => {
    asked("checkout");
    expect(await say("No")).toEqual({ status: "not_handled" });
  });

  it("another button, or switched off", async () => {
    asked("breakfast");
    expect(await tap("book_again", "Book Again")).toEqual({ status: "not_handled" });
    expect(await say("8am", { ...HOTEL, whatsapp_booking_bot_enabled: false })).toEqual({ status: "not_handled" });
    delete process.env.LIFECYCLE_CRON_ENABLED;
    expect(await say("8am")).toEqual({ status: "not_handled" });
  });
});

it("the request reaches the manager even when the answer can't be sent", async () => {
  asked("breakfast");
  meta.answer = metaError(400, 131047);
  expect(await say("8am")).toMatchObject({ status: "handled", request: { text: "Breakfast at 8 AM on Sat 9 January" } });
});
