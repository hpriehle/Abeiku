import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hotel } from "@/lib/db";
import type { WhatsAppMessage } from "@/lib/whatsapp/types";
import { booking, db, fakeFetch, HOTEL, meta, metaError, reset } from "@/lib/lifecycle/fake-db.test-helper";
import { BARE_NONE, BARE_TIMES, NOT_DIET, WORDS } from "./sentences.test-helper";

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

const ASK = "What time would you like breakfast? [7 AM|8 AM|9 AM]";
const SAME = "Same time every morning? [Yes|No]";
const NOTED = "Thank you, noted.";

describe("breakfast", () => {
  it("1 night: a button is stored and answered, no second question", async () => {
    asked("breakfast");
    expect(await press("8 AM")).toEqual({ status: "handled", request: { guest: "Ama Mensah", room: "Entire House", text: "Breakfast at 8 AM on Sat 9 January" } });
    expect(row()).toMatchObject({ breakfast_time: "08:00", breakfast_date: "2027-01-09", breakfast_daily: null });
    expect(answers()).toEqual(["Breakfast is at 8 AM tomorrow."]);
    expect(db.tables.chat_messages).toMatchObject([{ sender_type: "bot", wa_message_id: "wamid.1" }]);
  });

  it("3 nights: asks once whether it is the same every morning; one other morning keeps the daily time", async () => {
    asked("breakfast", { check_out: "2027-01-11" });
    await press("7 AM");
    expect(await tap("stay_daily_yes", "Yes")).toMatchObject({ request: { text: "Breakfast at 7 AM every morning" } });
    expect(row()).toMatchObject({ breakfast_time: "07:00", breakfast_daily: true });
    at("2027-01-09T11:59");
    await say("9");
    expect(await say("ok thanks")).toEqual({ status: "not_handled" }); // nothing is open any more
    expect(row()).toMatchObject({ breakfast_time: "09:00", breakfast_date: "2027-01-10", breakfast_daily: null, breakfast_daily_time: "07:00" });
    expect(answers()).toEqual([`Breakfast is at 7 AM tomorrow. ${SAME}`, "Breakfast is at 7 AM every morning.", "Breakfast is at 9 AM tomorrow."]);
  });

  it.each([["No", false], ["no thanks", false], ["Yes please", true], ["same time every day", true]])("'Same time every morning?' %s", async (text, daily) => {
    asked("breakfast", { check_out: "2027-01-11" });
    await say("8");
    await say(text);
    expect(row()).toMatchObject({ breakfast_daily: daily, breakfast_daily_time: daily ? "08:00" : null, dietary_needs: null });
  });

  it("'Same time every morning?' answered with something else: kept, answered, not a yes", async () => {
    asked("breakfast", { check_out: "2027-01-11" });
    await say("8");
    await say("ok thanks");
    await say("Yes, 9am every day");
    await say("no allergies");
    expect(row()).toMatchObject({ breakfast_time: "08:00", breakfast_daily: null, dietary_needs: "Yes, 9am every day" });
    expect(answers().slice(1)).toEqual([SAME, NOTED, NOTED]);
  });

  it("notes are added, never overwritten, also by a later 'none' or a message at the same moment", async () => {
    asked("breakfast");
    await say("allergic to nuts");
    at("2027-01-08T18:11");
    await Promise.all([say("no eggs"), say("my son is vegan"), say("no allergies")]);
    // The manager is not told "no dietary needs" when an allergy is on the booking.
    expect(await say("no allergies")).toMatchObject({ request: { text: `Wrote: "no allergies"` } });
    await say("8");
    await say("no eggs");
    const kept = String(row().dietary_needs).split("; ");
    expect(kept[0]).toBe("allergic to nuts");
    expect(kept.slice(1).sort()).toEqual(["my son is vegan", "no eggs", "no eggs"]);
    expect(answers().at(-1)).toBe(NOTED); // the time is known by now
  });

  it("a later evening's question: a bare no is no 'no dietary needs'; a time is for that morning", async () => {
    asked("breakfast_2027-01-10", { check_out: "2027-01-11", breakfast_time: "08:00", breakfast_date: "2027-01-09", breakfast_daily: false, breakfast_daily_asked_at: "2027-01-08T18:10:00Z" });
    Object.assign(db.tables.stay_messages[0], { template: "stay_breakfast_next", created_at: "2027-01-09T18:00:00Z" });
    at("2027-01-09T18:10");
    expect(await say("No")).toMatchObject({ status: "needs_person", request: { text: `Wrote: "No"` } });
    expect(row()).toMatchObject({ dietary_needs: null, breakfast_daily: false });
    await say("ok thank you for asking, 9am");
    await press("9 AM");
    expect(row()).toMatchObject({ breakfast_time: "09:00", breakfast_date: "2027-01-10", dietary_needs: "ok thank you for asking, 9am" });
    expect(answers()).toEqual([NOTED, `${NOTED} ${ASK}`, "Breakfast is at 9 AM tomorrow."]);
  });

  it("the last evening's checkout message asks for breakfast too", async () => {
    asked("checkout", { check_in: "2027-01-06" });
    db.tables.stay_messages[0].template = "stay_breakfast_next_checkout";
    await say("we leave early");
    await say("7:30");
    expect(row()).toMatchObject({ breakfast_time: "07:30", breakfast_date: "2027-01-09", dietary_needs: "we leave early" });
  });

  it("typed at 6 in the morning means today; a time that has passed is answered, not stored", async () => {
    asked("breakfast");
    at("2027-01-09T06:00");
    expect(await say("8am")).toMatchObject({ request: { text: "Breakfast at 8 AM on Sat 9 January" } });
    at("2027-01-09T10:00");
    expect(await say("9am")).toMatchObject({ status: "needs_person", request: { text: `Wrote: "9am"` } });
    expect(await press("9 AM")).toMatchObject({ status: "needs_person" });
    expect(row()).toMatchObject({ breakfast_time: "08:00", dietary_needs: null });
    expect(answers()).toEqual(["Breakfast is at 8 AM today.", NOTED, NOTED]);
    at("2027-01-09T12:00"); // breakfast is over
    expect(await say("9am")).toEqual({ status: "not_handled" });
    expect(await say("9am, allergic to nuts")).toMatchObject({ status: "needs_person", request: { text: `Wrote: "9am, allergic to nuts"` } });
  });

  it("only thanks: the open question again, nothing kept", async () => {
    asked("breakfast");
    for (const text of ["Thank you!", "🙏", "Good evening Dan", "ok 👍🏾"]) expect(await say(text)).toEqual({ status: "handled" });
    expect(row().dietary_needs).toBeNull();
    expect(answers()).toEqual([ASK, ASK, ASK, ASK]);
  });

  it("a long message is kept to the last word", async () => {
    asked("breakfast");
    const text = `${"We had a long drive.\n".repeat(60)}I am allergic to nuts`;
    expect(await say(text)).toMatchObject({ status: "needs_person" });
    expect(row().dietary_needs).toBe(text);
  });
});

describe("arrival time", () => {
  it("bare or with around; the last one counts", async () => {
    asked("tomorrow");
    at("2027-01-07T12:00");
    expect(await say("around 5pm")).toMatchObject({ request: { text: "Arrives around 5 PM" } });
    await say("11am");
    expect(row().arrival_time).toBe("11 AM");
    await say("5pm thank you so much");
    expect(row().arrival_time).toBe("5 PM");
    expect(answers()).toEqual(["See you around 5 PM.", "Noted, you arrive around 11 AM, and check-in is from 3 PM.", "See you around 5 PM."]);
  });

  it("anything else goes to a person and is answered; only a diet is kept with the stay", async () => {
    asked("tomorrow");
    at("2027-01-07T12:00");
    for (const text of ["We should get there between 4 and 5pm", "around 10", "No", "5pm but my wife is vegan"]) expect(await say(text)).toMatchObject({ status: "needs_person", request: { text: `Wrote: "${text}"` } });
    await say("thanks");
    expect(row()).toMatchObject({ arrival_time: null, breakfast_time: null, dietary_needs: "5pm but my wife is vegan" });
    expect(answers()).toEqual([NOTED, NOTED, NOTED, NOTED, "What time do you expect to arrive?"]);
  });

  it("never once breakfast is asked", async () => {
    asked("breakfast");
    for (const text of ["around 7pm", "8pm", "around 8", "8am but my wife's vegan and doesn't arrive till later"]) await say(text);
    expect(row()).toMatchObject({ arrival_time: null, breakfast_time: null });
    expect(answers()).toEqual(Array(4).fill(`${NOTED} ${ASK}`));
  });
});

describe("questions to us", () => {
  const ONLY_WIFI = ["What's the wifi password?", "Hi Dan, what is the wifi password? Thanks", "wifi password please", "wifi?", "Good evening, can I get the wifi password please?", "How do I connect to the Wi-Fi?", "Password for the wifi?"];
  const ONLY_MENU = ["What is on the menu?", "Hello, can we see the menu please", "What do you have for lunch?"];
  const WIFI = { ...HOTEL, wifi_password: "sea-breeze" };

  it.each([...ONLY_WIFI, ...ONLY_MENU])("nothing but a wifi or menu question, no answer in the settings: a person, nothing kept (%s)", async (text) => {
    asked("breakfast");
    expect(await say(text)).toEqual({ status: "needs_person", request: { guest: "Ama Mensah", room: "Entire House", text: `Asks: "${text}"` } });
    expect(row().dietary_needs).toBeNull();
    expect(meta.sent).toEqual([]); // the caller says that a person will answer
  });

  it.each(ONLY_WIFI)("nothing but the wifi question: only the password (%s)", async (text) => {
    asked("breakfast");
    expect(await say(text, WIFI)).toEqual({ status: "handled" });
    expect(row().dietary_needs).toBeNull();
    expect(answers()).toEqual(["The wifi password is sea-breeze"]);
  });

  const MORE_THAN_WIFI = [
    "kiwi makes me sick can I get the wifi password", "Shellfish gives me hives how do I get the wifi password", 
    "can I get the wifi password kiwi makes me sick", "wifi password please kiwi makes me sick", "Hi Dan what's the wifi password and shellfish gives me hives", "wifi password? kiwi makes me sick", "8am, no nuts. Wifi password?", "wifi password 🥜",
  ];
  it.each(MORE_THAN_WIFI)("more than the wifi question: kept, with and without a password (%s)", async (text) => {
    for (const hotel of [WIFI, HOTEL]) {
      asked("breakfast", { check_out: "2027-01-11" });
      expect(await say(text, hotel)).toMatchObject({ status: "needs_person", request: { text: `Wrote: "${text}"` } });
      expect(row()).toMatchObject({ breakfast_time: null, dietary_needs: text });
      expect(answers()).toEqual([...(hotel === WIFI ? ["The wifi password is sea-breeze"] : []), `${NOTED} ${ASK}`]);
    }
  });

  it("more than the menu question: kept, next to the menu", async () => {
    asked("breakfast");
    const hotel = { ...HOTEL, room_service_menu: [{ category: "Lunch", items: [{ name: "Jollof", price: 40 }] }] };
    expect(await say("kiwi makes me sick what is on the menu", hotel)).toMatchObject({ status: "needs_person", request: { text: `Wrote: "kiwi makes me sick what is on the menu"` } });
    await say("what is on the menu kiwi makes me sick", hotel);
    expect(row().dietary_needs).toBe("kiwi makes me sick what is on the menu; what is on the menu kiwi makes me sick");
  });

  it("with nothing asked, more than the wifi question still reaches a person", async () => {
    asked("checkout");
    expect(await say("kiwi makes me sick can I get the wifi password", WIFI)).toMatchObject({ status: "needs_person", request: { text: `Asks: "kiwi makes me sick can I get the wifi password"` } });
  });

  it.each(NOT_DIET)("no dietary need, a person answers (%s)", async (text) => {
    asked("breakfast");
    expect(await say(text)).toMatchObject({ status: "needs_person", request: { text: `Asks: "${text}"` } });
    expect(row().dietary_needs).toBeNull();
    expect(meta.sent).toEqual([]);
  });

  it("after the answer only what they can't eat is added", async () => {
    asked("breakfast", { check_out: "2027-01-11" });
    const hotel = { ...HOTEL, room_service_menu: [{ category: "Meals", items: [{ name: "Jollof rice", price: 40 }] }] };
    await say("8");
    await say("yes");
    await say("no nuts please");
    for (const text of [...NOT_DIET, "We loved the beach today", "8am tomorrow please"]) await say(text, hotel);
    expect(await say("2 jollof please", hotel)).toEqual({ status: "not_handled" }); // the caller confirms it
    expect(row().dietary_needs).toBe("no nuts please");
    for (const text of ["I am vegetarian", "no eggs either", "No kiwi please, and can we have extra towels"]) await say(text, hotel);
    expect(row().dietary_needs).toBe("no nuts please; I am vegetarian; no eggs either; No kiwi please, and can we have extra towels");
  });

  it.each(["no thank you", "No thanks, all good", "Nothing, thank you", "we're fine thanks"])("nothing needed before checkout: a short thanks, nobody is asked (%s)", async (text) => {
    asked("checkout");
    db.tables.stay_messages[0].template = "stay_checkout";
    expect(await say(text)).toEqual({ status: "handled" });
    expect(answers()).toEqual(["Thank you. Have a safe trip home."]);
    expect(row().dietary_needs).toBeNull();
  });

  it.each(["Can we have dinner at 7 kiwi makes me sick", "I'm allergic to nuts and the shower is broken"])("a person answers, and what they can't eat is kept (%s)", async (text) => {
    asked("breakfast");
    expect(await say(text)).toMatchObject({ status: "needs_person", request: { text: `Asks: "${text}"` } });
    expect(row().dietary_needs).toBe(text);
    expect(meta.sent).toEqual([]);
  });

  it("a question at the end of something else: kept and answered", async () => {
    asked("breakfast");
    expect(await say("kiwi makes me sick is the pool open?")).toMatchObject({ request: { text: `Wrote: "kiwi makes me sick is the pool open?"` } });
    expect(row().dietary_needs).toBe("kiwi makes me sick is the pool open?");
    expect(answers()).toEqual([`${NOTED} ${ASK}`]);
  });

  it("known: answered, but the password only from arrival day", async () => {
    asked("breakfast");
    const hotel = { ...HOTEL, wifi_password: "sea-breeze", room_service_menu: [{ category: "Lunch", items: [{ name: "Jollof", price: 40 }] }] };
    expect(await say("wifi password please", hotel)).toEqual({ status: "handled" });
    await say("What is on the menu?", hotel);
    await say("8am. What is the wifi password?", hotel);
    expect(row()).toMatchObject({ breakfast_time: null, dietary_needs: null });
    expect(answers()).toEqual(["The wifi password is sea-breeze", "We have Jollof (GHS 40).", "The wifi password is sea-breeze", `${NOTED} ${ASK}`]);
    at("2027-01-05T10:00");
    expect(await say("Do you have wifi?", hotel)).toMatchObject({ status: "needs_person" });
  });

  it.each(["Do you have vegan options?", "Can you make it without kiwi?", "Can I have no nuts", "8 please, is there anything without gluten?", "8am, no nuts. Wifi password?", "8am?"])("may say what they can't eat, or more than the question: kept and answered (%s)", async (text) => {
    asked("breakfast");
    expect(await say(text)).toMatchObject({ status: "needs_person", request: { text: `Wrote: "${text}"` } });
    expect(row()).toMatchObject({ breakfast_time: null, dietary_needs: text });
    expect(answers()).toEqual([`${NOTED} ${ASK}`]);
  });
});

describe("nothing asked", () => {
  it.each(["No", "8am", "Breakfast at 8 please", "We arrive at 6pm", "The breakfast was great", "Is the pool open?", "Thank you!", "The shower is broken"])("not handled: %s", async (text) => {
    asked("checkout");
    expect(await say(text)).toEqual({ status: "not_handled" });
    expect(meta.sent).toEqual([]);
  });

  it("an allergy is still kept, a question about meals still reaches a person", async () => {
    asked("checkout");
    await say("I am allergic to nuts");
    expect(row().dietary_needs).toBe("I am allergic to nuts");
    expect(answers()).toEqual([NOTED]);
    expect(await say("What time is breakfast?")).toMatchObject({ status: "needs_person", request: { text: `Asks: "What time is breakfast?"` } });
    expect(await say("The wifi is not working")).toMatchObject({ status: "needs_person" });
  });
});

describe("not ours", () => {
  it.each([
    ["not paid", { payment_status: "unpaid" }],
    ["cancelled", { booking_status: "cancelled" }],
    ["left already", { check_in: "2027-01-01", check_out: "2027-01-02" }],
    ["someone else", { phone: "+233240000002" }],
  ])("%s", async (_, over) => {
    asked("breakfast", over);
    expect(await say("8am")).toEqual({ status: "not_handled" });
    expect(meta.sent).toEqual([]);
  });

  it("another button, or switched off", async () => {
    asked("breakfast");
    expect(await tap("book_again", "Book Again")).toEqual({ status: "not_handled" });
    expect(await press("Book Again")).toEqual({ status: "not_handled" });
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

// Every sentence of the CHECK and FIX files of abeiku-stay-messages and abeiku-stay-diet, and of the parser this replaced.
describe("what guests wrote in the checks, as the answer to the first breakfast question", () => {
  const start = (text: string) => {
    asked("breakfast", { check_out: "2027-01-11" });
    at("2027-01-08T18:05");
    return say(text);
  };

  it.each(BARE_TIMES)("a bare time: %s", async (text, time) => {
    await start(text);
    expect(row()).toMatchObject({ breakfast_time: time, dietary_needs: null, arrival_time: null });
    expect(answers()).toEqual([expect.stringMatching(/^Breakfast is at .* tomorrow\. Same time every morning\? \[Yes\|No\]$/)]);
  });

  it.each(BARE_NONE)("a bare no: %s", async (text) => {
    expect(await start(text)).toMatchObject({ status: "handled", request: { text: "No dietary needs" } });
    expect(row()).toMatchObject({ breakfast_time: null, dietary_needs: "", arrival_time: null });
    expect(answers()).toEqual([`${NOTED} ${ASK}`]);
  });

  it.each(WORDS)("kept word for word: %s", async (text) => {
    expect(await start(text)).toMatchObject({ status: "needs_person", request: { text: `Wrote: "${text}"` } });
    expect(row()).toMatchObject({ breakfast_time: null, breakfast_daily: null, breakfast_daily_time: null, dietary_needs: text, arrival_time: null });
    expect(answers()).toEqual([`${NOTED} ${ASK}`]);
  });
});
