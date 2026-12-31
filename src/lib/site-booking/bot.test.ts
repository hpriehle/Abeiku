import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Hotel } from "@/lib/db";
import type { WhatsAppMessage } from "@/lib/whatsapp/types";
import { HOTEL_ID, meta, paidReport, pay, resetWorld, shown, site, SITE_SECRET, tables, worldFetch } from "./fake-world.test-helper";

process.env.SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
const alertBookingIds = vi.fn(async (...a: unknown[]) => void a);
vi.mock("@/lib/alerts", () => ({ alertBookingIds: (...a: unknown[]) => alertBookingIds(...a) }));
const opsAlert = vi.fn(async (...a: unknown[]) => void a);
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: (...a: unknown[]) => opsAlert(...a) }));
const ai = vi.fn<(text: string, facts: string, situation: string) => Promise<unknown>>();
vi.mock("@/lib/ai", () => ({ interpretSiteMessage: (a: string, b: string, c: string) => ai(a, b, c), interpretMessage: vi.fn() }));

const { handleMessage } = await import("@/lib/whatsapp/state-machine");
const { hotelStorage } = await import("@/lib/hotel-context");
const { POST: report } = await import("@/app/api/public/referral/[hotelSlug]/booking/route");
const { POST: pickDates } = await import("@/app/api/booking/dates/route");
const { safeReply } = await import("./bot");

const { B, T } = await import("./texts");

const PHONE = "233240000001";
let seq = 0;
const hotel = () => tables.hotels[0] as unknown as Hotel;
const send = (m: Partial<WhatsAppMessage>) =>
  hotelStorage.run({ hotelId: HOTEL_ID, hotel: hotel() }, () => handleMessage({ from: PHONE, id: `in.${++seq}`, timestamp: "0", type: "text", ...m } as WhatsAppMessage, PHONE, "Ama"));
/** Sends a text; answers with what the guest saw and what the bot returned. */
async function run(m: Partial<WhatsAppMessage>) {
  const from = meta.sent.length;
  const needs = await send(m);
  return { out: meta.sent.slice(from).map(shown), needs };
}
const say = async (body: string) => (await run({ text: { body } })).out.join("\n");
const ask = (body: string) => run({ text: { body } });
/** Presses the newest button with this title. */
function press(title: string) {
  for (const m of [...meta.sent].reverse()) {
    const buttons = (m.interactive as { action: { buttons?: { reply: { id: string; title: string } }[] } } | undefined)?.action.buttons;
    const reply = buttons?.find((b) => b.reply.title === title)?.reply;
    if (reply) return run({ type: "interactive", interactive: { type: "button_reply", button_reply: reply } });
  }
  throw new Error(`no button ${title}`);
}
const tap = async (title: string) => (await press(title)).out.join("\n");
const calls = (path: string) => site.calls.filter((c) => c.path === path);
const draft = () => (tables.conversations[0].context as { site: Record<string, unknown> }).site;
const postReport = (body: unknown) =>
  report(new NextRequest("https://abeiku.test/x", { method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer referral" } }), { params: Promise.resolve({ hotelSlug: "aracuya" }) });
const booked = () => meta.sent.map(shown).filter((s) => s.startsWith("{stay_booked"));

/** Up to the open question "how would you like to pay". */
async function toPayment(dates = "8 to 10 January") {
  await say(`I'd like to book ${dates}`);
  await say("2");
  await tap("Entire House");
  await say("Ama Mensah");
  return tap("Yes");
}
async function toHold() {
  await toPayment();
  await tap("MoMo or Ghana card");
  return site.bookings.at(-1)!;
}

beforeEach(() => {
  resetWorld();
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
  vi.stubGlobal("fetch", worldFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(process.env, {
    ARACUYA_BOT_URL: "https://site.test", BOT_API_SECRET: SITE_SECRET, ABEIKU_REFERRAL_SECRET: "referral", LIFECYCLE_CRON_ENABLED: "true", NEXT_PUBLIC_APP_URL: "https://abeiku.test",
  });
  delete process.env.ANTHROPIC_API_KEY;
});
afterEach(() => {
  // Whatever the test did: no processor names, no reply instructions, no error text, one emoji at most.
  for (const text of meta.sent.map(shown)) {
    // Without the links: a random booking id can end in "FEE".
    expect(text.replace(/<http[^>]*>/g, "")).not.toMatch(/stripe|paystack|just reply|reply here|tell me here|text for the log|pay later|fee\b|undefined|null|NaN/i);
    expect([...text.matchAll(/\p{Extended_Pictographic}/gu)].length).toBeLessThanOrEqual(1);
    if (!text.startsWith("{")) expect(text.length).toBeLessThan(1000);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("booking in the chat", { timeout: 20_000 }, () => {
  it("start to finish: held after the yes and the payment choice, booked only when the money lands", async () => {
    expect(await say("Hi")).toBe("Hello Ama, this is Aracuya. Would you like to book a stay? [Book a stay|See the rooms|Talk to a person]");
    expect(await tap("Book a stay")).toBe(`What dates would you like to stay? <https://abeiku.test/booking/dates?hotel=aracuya&phone=${PHONE}&guests=1>`);
    expect(await say("8 to 10 January")).toBe("How many guests will stay Fri 8 to Sun 10 January?");
    expect(await say("3")).toBe(
      "Fri 8 to Sun 10 January is free:\n2 Rooms: GH₵1,350 a night, GH₵2,700 in total\nEntire House: GH₵2,000 a night, GH₵4,000 in total\n\nWhich would you like? [2 Rooms|Entire House]"
    );
    expect(await tap("Entire House")).toBe("What name should the booking be under?");
    expect(await say("Ama Mensah")).toBe("Entire House, Fri 8 to Sun 10 January, 3 guests, for Ama Mensah. The total is GH₵4,000. Shall we go ahead? [Yes|Change something|Cancel]");
    expect(calls("hold")).toHaveLength(0);
    expect(await tap("Yes")).toBe("How would you like to pay? Mobile Money and Ghana cards are charged in cedis, other cards in US dollars. [MoMo or Ghana card|Other card]");
    expect(calls("hold")).toHaveLength(0);

    const link = await tap("MoMo or Ghana card");
    const [b] = site.bookings;
    expect(link).toBe(`Entire House, Fri 8 to Sun 10 January is held for you for 30 minutes. The amount to pay is GH₵4,000. We'll write to you here once the payment arrives. <${b.payUrl}>`);
    expect(calls("hold")[0].body).toMatchObject({ rooms: 3, checkIn: "2027-01-08", checkOut: "2027-01-10", name: "Ama Mensah", phone: PHONE, guests: 3, method: "momo" });
    expect(meta.sent.map(shown).join()).not.toMatch(/booked|confirmed/i);
    expect(tables.bookings ?? []).toEqual([]);

    pay(b.bookingId);
    expect((await postReport(paidReport(b))).status).toBe(200);
    expect(await (await postReport(paidReport(b))).json()).toMatchObject({ duplicate: true });
    expect(booked()).toEqual(["{stay_booked: Ama / Entire House / Fri 8 to Sun 10 January}"]);
    expect(tables.bookings).toMatchObject([{ external_ref: b.bookingId, payment_status: "paid", total_price: 4000 }]);
    expect(tables.referral_booking_events).toMatchObject([{ payload: { source: "whatsapp_bot" } }]);
    expect(alertBookingIds).toHaveBeenCalledTimes(1);
    expect(await say("Hello")).toBe("Hello Ama, you're booked: Entire House, Fri 8 to Sun 10 January. How can we help?");
  });

  it("another card: dollars from the hold reply", async () => {
    await toPayment();
    expect(await tap("Other card")).toContain("The amount to pay is US$258.06.");
  });

  it("everything in one message skips the questions", async () => {
    expect(await say("Can I book the entire house for 4 people from 8th to 10th January?")).toBe("Do you mean Fri 8 to Sun 10 January? [Yes|Other dates]");
    expect(await say("yes")).toBe("What name should the booking be under?");
    expect(await say("my name is Kofi Asante")).toMatch(/^Entire House, Fri 8 to Sun 10 January, 4 guests, for Kofi Asante\./);
    expect(await say("yes please")).toContain("How would you like to pay?");
    expect(await say("card or momo, what is better")).toContain("How would you like to pay?");
    expect(await say("momo")).toContain("held for you");
  });

  it("days the wrong way round are asked again, never a month", async () => {
    await say("book");
    for (const text of ["10 to 8 January", "15 to 8 January", "10 to 8"]) expect(await say(text)).toContain("Checkout has to be after check-in. What dates would you like to stay?");
    expect(await say("8 to 10 January")).toBe("How many guests will stay Fri 8 to Sun 10 January?");
  });
  it("until a day before the arrival is asked again too", async () => {
    await say("arriving 10 January");
    expect(await say("until the 8th")).toContain("Checkout has to be after check-in.");
  });
  it.each([["I want to book 8 to 10 January for 2", "2"], ["I want to book 5th to 7th February for 6", "6"]])("%s: the guests are not asked again", async (text, guests) => {
    expect(await say(text)).toContain("Which would you like?");
    expect(draft().guests).toBe(Number(guests));
  });
  it("for 2, asked for the nights: nights", async () => {
    await say("arriving 8 January");
    expect(await say("for 2")).toBe("How many guests will stay Fri 8 to Sun 10 January?");
    expect(draft()).toMatchObject({ checkOut: "2027-01-10" });
  });
  it("dinner for 4 changes nothing about a held stay", async () => {
    await toHold();
    await say("dinner for 4 please");
    expect(site.bookings.map((b) => b.status)).toEqual(["hold"]);
  });
  it("arrival day only: asks for the nights", async () => {
    await say("book");
    expect(await say("January 8")).toBe("Arriving Fri 8 January. How many nights would you like to stay?");
    await say("two");
    expect(draft()).toMatchObject({ checkIn: "2027-01-08", checkOut: "2027-01-10" });
  });

  it("a range whose end has no month, and days alone", async () => {
    expect(await say("from the 8th of January to the 10th")).toBe("How many guests will stay Fri 8 to Sun 10 January?");
    expect(draft()).toMatchObject({ checkIn: "2027-01-08", checkOut: "2027-01-10" });
    tables.conversations[0].context = {};
    expect(await say("15th to 18th")).toBe("How many guests will stay Fri 15 to Mon 18 January?");
    tables.conversations[0].context = {};
    expect(await say("from the 15th")).toMatch(/^Arriving Fri 15 January\. How many nights/);
    tables.conversations[0].context = {};
    await say("book");
    expect(await say("8th")).toMatch(/^Arriving Fri 8 January\. How many nights/);
    expect(await say("until the 10th")).toBe("How many guests will stay Fri 8 to Sun 10 January?");
    expect(draft()).toMatchObject({ checkIn: "2027-01-08", checkOut: "2027-01-10" });
  });
  it("sold out: says so and offers free dates nearby", async () => {
    site.taken = ["2027-01-08"];
    expect(await say("8 to 10 January")).toBe("Sorry, Fri 8 to Sun 10 January is already taken. These dates are free. Would one of them suit you? [9 Jan to 11 Jan|10 Jan to 12 Jan|Other dates]");
    expect(await tap("9 Jan to 11 Jan")).toBe("How many guests will stay Sat 9 to Mon 11 January?");
    expect(draft()).toMatchObject({ checkIn: "2027-01-09", checkOut: "2027-01-11" });
  });

  it("dates that can't be used", async () => {
    await say("book");
    expect(await say("8 January 2026 to 9 January 2026")).toMatch(/^That day has already passed\./);
    expect(await say("10 January to 10 January")).toMatch(/^(Checkout has to be after|We can take bookings of up to 30)/);
    expect(await say("8 January to 20 March")).toMatch(/^We can take bookings of up to 30 nights/);
  });

  it("a big group goes to a person", async () => {
    await say("8 to 10 January");
    const { out, needs } = await ask("9 people");
    expect(out[0]).toContain("sleeps up to 6");
    expect(needs).toEqual({ kind: "needs_person", reason: "A group of 9, Fri 8 to Sun 10 January" });
  });

  it("an old Yes for other dates agrees to nothing", async () => {
    await say("8 to 10 January");
    await say("2");
    await tap("1 Room");
    await say("Ama Mensah");
    const old = meta.sent.at(-1);
    await say("change to 15 to 17 January");
    meta.sent.push(old!);
    expect(await tap("Yes")).toMatch(/^1 Room, Fri 15 to Sun 17 January/);
    expect(calls("hold")).toHaveLength(0);
  });

  it("a message the webhook stored already is not stored again", async () => {
    tables.chat_messages = [{ id: "m1", hotel_id: HOTEL_ID, wa_message_id: "in.stored", direction: "inbound" }];
    expect((await run({ id: "in.stored", text: { body: "Hi" } })).out).toHaveLength(1);
    await say("Hello");
    expect(tables.chat_messages.filter((m) => m.direction === "inbound")).toHaveLength(2);
  });
  it("the same webhook twice is answered once", async () => {
    await run({ id: "in.same", text: { body: "Hi" } });
    expect((await run({ id: "in.same", text: { body: "Hi" } })).out).toEqual([]);
  });

  it("without the site settings, and for another hotel, today's flow runs", async () => {
    delete process.env.BOT_API_SECRET;
    expect(await say("Hi")).toContain("boutique hotel");
    process.env.BOT_API_SECRET = SITE_SECRET;
    tables.hotels[0].slug = "other";
    expect(await say("Hi")).toContain("boutique hotel");
  });
});

describe("the date page", () => {
  const page = async (checkIn: string, checkOut: string) => {
    const res = await pickDates(new NextRequest("https://abeiku.test/api/booking/dates", { method: "POST", body: JSON.stringify({ hotel: "aracuya", phone: PHONE, checkIn, checkOut, guests: 1 }) }));
    return { status: res.status, body: await res.json() };
  };
  it("carries on in the chat", async () => {
    await say("book");
    expect(await page("2027-01-08", "2027-01-10")).toMatchObject({ status: 200, body: { title: "Dates received" } });
    expect(shown(meta.sent.at(-1)!)).toBe("How many guests will stay Fri 8 to Sun 10 January?");
  });
  it("taken, site down, or a chat that isn't choosing: said on the page, nothing sent", async () => {
    expect((await page("2027-01-08", "2027-01-10")).status).toBe(409);
    await say("book");
    const before = meta.sent.length;
    site.taken = ["2027-01-09"];
    expect((await page("2027-01-08", "2027-01-10")).body.error).toBe("Those dates are taken. Please choose other dates.");
    site.down = true;
    expect((await page("2027-01-08", "2027-01-10")).body.error).toMatch(/^We couldn't check those dates/);
    expect(meta.sent).toHaveLength(before);
  });
});

describe('"I paid"', () => {
  it("not yet: waiting", async () => {
    await toHold();
    expect(await ask("I have paid")).toEqual({ out: ["We're waiting for the payment. It can take a few minutes, and we'll write to you as soon as it arrives."], needs: undefined });
  });
  it("confirmed before the report: says so, records it once, the later report changes nothing", async () => {
    const b = await toHold();
    pay(b.bookingId);
    expect(await say("I paid")).toBe("{stay_booked: Ama / Entire House / Fri 8 to Sun 10 January}\nYour payment has arrived and you're booked: Entire House, Fri 8 to Sun 10 January.");
    await postReport(paidReport(b));
    await say("I paid");
    expect(booked()).toHaveLength(1);
    expect(tables.bookings).toHaveLength(1);
    expect(alertBookingIds).toHaveBeenCalledTimes(1);
  });
  it("confirmed but not saved here: the guest is told, a person looks", async () => {
    const b = await toHold();
    pay(b.bookingId);
    tables.hotels[0].slug = "aracuya";
    const real = worldFetch;
    vi.stubGlobal("fetch", (i: string | URL | Request, init?: RequestInit) => (String(i instanceof Request ? i.url : i).includes("referral_booking_events") ? Promise.resolve(Response.json({ message: "down" }, { status: 500 })) : real(i, init)));
    const { out, needs } = await ask("I paid");
    expect(out.at(-1)).toContain("you're booked");
    expect(needs).toMatchObject({ kind: "needs_person", bookingId: b.bookingId });
    expect(opsAlert).toHaveBeenCalled();
  });
  it("expired: dates are free, start again makes a new hold with a new key", async () => {
    const b = await toHold();
    vi.setSystemTime(new Date("2027-01-02T12:40:00Z"));
    expect(await say("I paid")).toBe("That payment link has ended and the dates are free again. Would you like to start again? [Same dates|Other dates|Cancel]");
    expect(await tap("Same dates")).toMatch(/^Entire House, Fri 8 to Sun 10 January, 2 guests, for Ama Mensah\./);
    await tap("Yes");
    expect(await tap("MoMo or Ghana card")).toContain("30 minutes");
    expect(site.bookings.map((x) => x.status)).toEqual(["expired", "hold"]);
    expect(site.bookings[1].key).not.toBe(b.key);
  });
  it("paid after the hold ended: a person checks, never booked", async () => {
    const b = await toHold();
    await say("cancel");
    await tap("Cancel them");
    pay(b.bookingId);
    const { out, needs } = await ask("I have paid");
    expect(out).toEqual(["Thank you. A person from our team is checking your payment and will write to you here."]);
    expect(needs).toMatchObject({ kind: "needs_person", bookingId: b.bookingId });
    expect(booked()).toEqual([]);
  });
  it("nothing known: a person checks", async () => {
    expect((await ask("I paid")).needs).toMatchObject({ kind: "needs_person" });
  });
});

describe("changing and cancelling", () => {
  it("cancel: releases the hold and warns about the old link", async () => {
    const b = await toHold();
    expect(await say("please cancel")).toBe("Entire House, Fri 8 to Sun 10 January is still held for you. Would you like to keep these dates or cancel them? [Keep my dates|Cancel them]");
    expect(b.status).toBe("hold");
    expect(await tap("Cancel them")).toBe("The dates are released and nothing is booked. Please don't use the old payment link.");
    expect(b.status).toBe("released");
  });
  it("new dates: cancels, then the new summary; still one open hold", async () => {
    await toHold();
    expect(await say("Can we come 15 to 17 January instead?")).toBe(
      "Entire House, Fri 8 to Sun 10 January is still held for you. To change to Fri 15 to Sun 17 January, we cancel this first. Would you like to keep these dates or cancel them? [Keep my dates|Cancel them]"
    );
    expect(calls("cancel")).toHaveLength(0);
    const text = await tap("Cancel them");
    expect(calls("cancel")).toHaveLength(1);
    expect(text).toMatch(/^Please don't use the old payment link, we'll make a new one\. Entire House, Fri 15 to Sun 17 January/);
    await tap("Yes");
    await tap("Other card");
    expect(site.bookings.map((b) => b.status)).toEqual(["released", "hold"]);
  });
  it("another way to pay: the new link replaces the old one", async () => {
    await toHold();
    expect(await say("visa card")).toMatch(/^Please don't use the old payment link\. Entire House, .*US\$258\.06/);
    expect(site.bookings.map((b) => b.status)).toEqual(["released", "hold"]);
  });
  it.each(["card", "Card", "I want to pay by card"])("with a MoMo link open, %s → the card link, the old one is called off", async (text) => {
    await toHold();
    const { out, needs } = await ask(text);
    const [old, now] = site.bookings;
    expect(needs).toBeUndefined();
    expect(out).toEqual([`Please don't use the old payment link. Entire House, Fri 8 to Sun 10 January is held for you for 30 minutes. The amount to pay is US$258.06. We'll write to you here once the payment arrives. <${now.payUrl}>`]);
    expect([old.status, now.status, now.method]).toEqual(["released", "hold", "card"]);
    // The same way again is the same link, and back to MoMo is another new one.
    expect(await say("card")).toMatch(/^Entire House/);
    expect(await tap("MoMo or Ghana card")).toMatch(/^Please don't use the old payment link\. .*GH₵4,000/);
    expect(site.bookings.map((b) => b.status)).toEqual(["released", "released", "hold"]);
  });
  it.each(["can I pay by card?", "is card ok?", "can I use my visa card?", "do I pay by card", "Can I pay by card instead?", "do you accept cards?"])("%s: a question, the link changes only on the tap", async (text) => {
    const b = await toHold();
    expect(await say(text)).toBe("Yes, you can pay with another card, in US dollars. We'd send a new link in place of the one you have. Which would you like? [Keep this link|Other card]");
    expect(site.bookings.map((x) => x.status)).toEqual(["hold"]);
    expect(await tap("Keep this link")).toContain(b.payUrl);
    await say(text);
    expect(await tap("Other card")).toMatch(/^Please don't use the old payment link\. .*US\$258\.06/);
    expect(await say("is mobile money fine?")).toMatch(/^Yes, you can pay with Mobile Money or a Ghana card, in cedis\..*\[Keep this link\|MoMo or Ghana card\]$/);
    expect(site.bookings.map((x) => x.status)).toEqual(["released", "hold"]);
  });
  it("a question about the way to pay before any link holds nothing", async () => {
    await toPayment();
    expect(await say("can I pay by card?")).toMatch(/^How would you like to pay\?/);
    expect(site.bookings).toEqual([]);
  });
  it("card at the question how to pay: the card link, nothing to warn about", async () => {
    await toPayment();
    expect(await say("card")).toMatch(/^Entire House.*US\$258\.06/);
  });
  it("a declined card is no choice", async () => {
    await toHold();
    expect((await ask("my card was declined")).needs).toMatchObject({ kind: "needs_person" });
    expect(site.bookings).toHaveLength(1);
  });
  it("came back from the pay page unpaid: the old link is not sent again", async () => {
    const b = await toHold();
    expect(await say("send me the link again")).toContain(b.payUrl);
    b.status = "released";
    expect(await say("send me the link again")).toMatch(/^That payment link has ended/);
  });
  it("paid in the meantime: nothing is cancelled, a person takes over", async () => {
    const b = await toHold();
    pay(b.bookingId);
    const { out, needs } = await ask("cancel");
    expect(out.at(-1)).toBe("A person from our team will help you with that here. Your booking stays as it is until then.");
    expect(needs).toMatchObject({ kind: "needs_person", bookingId: b.bookingId });
    expect(tables.bookings).toHaveLength(1);
  });
  it.each(["Please cancel my booking", "I want to change my dates", "can we come 9 to 11 January"])("a paid guest: %s → a person, no promise", async (text) => {
    const b = await toHold();
    pay(b.bookingId);
    await postReport(paidReport(b));
    const { out, needs } = await ask(text);
    expect(out).toEqual(["A person from our team will help you with that here. Your booking stays as it is until then."]);
    expect(needs).toMatchObject({ kind: "needs_person", bookingId: b.bookingId });
    expect(calls("cancel")).toHaveLength(0);
    expect(tables.bookings[0]).toMatchObject({ booking_status: "confirmed", check_in: "2027-01-08" });
  });
});

describe("free text and a held stay", { timeout: 20_000 }, () => {
  const HELD = "Entire House, Fri 8 to Sun 10 January is held for you for";
  // From the CHECK, and more like them.
  it.each([
    "I will pay tomorrow", "ok I'll send it today", "is breakfast included on Saturday?", "I'll pay tonight", "I will do it tomorrow morning", "can I pay tomorrow?", "Thanks, I'll pay on Friday",
    "is there wifi today?", "do you have wifi", "what time is check-in on Friday?", "see you Friday!", "Tomorrow", "my sister arrives on 9 January", "will the weather change on Saturday?",
    "dinner for 4 people on 9 January please", "can we have tea instead of coffee", "is there a fee to cancel?", "what happens if I cancel?", "don't cancel", "can you change the sheets on Saturday?",
    "I can't pay before 9 January", "keep my dates", "Easter weekend", "8 to 10 January", "my momo is not working",
    "we will arrive Friday at 6pm", "we arrive on Friday around 3pm", "what is there to do at the weekend?", "can we check in today?", "I left my bag there on Monday", "let me think",
  ])("%s: the hold stays, the link comes again", async (text) => {
    const b = await toHold();
    const { out } = await ask(text);
    expect(b.status).toBe("hold");
    expect(calls("cancel")).toHaveLength(0);
    expect(out.at(-1)).toContain(HELD);
    expect(out.at(-1)).toContain(b.payUrl);
    expect(out.join()).not.toMatch(/old payment link|How many nights|What dates/);
    expect(site.bookings).toHaveLength(1);
  });
  it.each(["change", "cancel", "book", "paid"])("the AI takes a question for \"%s\": still nothing changes", async (intent) => {
    const b = await toHold();
    process.env.ANTHROPIC_API_KEY = "k";
    ai.mockResolvedValue({ intent, reply: "", extracted: { check_in: "2027-01-09", check_out: "2027-01-12" } });
    const { needs } = await ask("is breakfast included on Saturday?");
    expect(needs).toMatchObject({ kind: "needs_person", bookingId: b.bookingId });
    expect(b.status).toBe("hold");
    expect(draft()).toMatchObject({ hold: { bookingId: b.bookingId } });
    expect(draft().release).toBeUndefined();
  });
  it.each(["please cancel", "Can you cancel my booking?", "I want to change my dates", "Can we come 15 to 17 January instead?", "15 to 17 January", "we are 5 people", "never mind"])("%s: asks first, and keeping keeps", async (text) => {
    const b = await toHold();
    expect(await say(text)).toMatch(/still held for you\..*\[Keep my dates\|Cancel them\]$/);
    // Words are not the tap.
    for (const word of ["yes", "cancel them", "no"]) expect(await say(word)).toMatch(/\[Keep my dates\|Cancel them\]$/);
    expect(b.status).toBe("hold");
    expect(await tap("Keep my dates")).toContain(b.payUrl);
    expect(b.status).toBe("hold");
    expect(calls("cancel")).toHaveLength(0);
  });
  it("other dates, then the tap: asks for the dates", async () => {
    const b = await toHold();
    await say("I want to change my dates");
    expect(await tap("Cancel them")).toMatch(/^Please don't use the old payment link, we'll make a new one\. What dates/);
    expect(b.status).toBe("released");
  });
  it("two taps on Cancel them, and an old one with a newer hold", async () => {
    await toHold();
    await say("cancel");
    await tap("Cancel them");
    expect(await tap("Cancel them")).toBe("No problem, nothing is booked.");
    const old = meta.sent.findLast((m) => shown(m).includes("Cancel them"))!;
    const b = await toHold();
    meta.sent.push(old);
    expect(await tap("Cancel them")).toContain(b.payUrl);
    expect(b.status).toBe("hold");
  });
  it("old buttons from before the link only ask", async () => {
    const b = await toHold();
    for (const title of ["Cancel", "Change something"]) expect(await tap(title)).toMatch(/\[Keep my dates\|Cancel them\]$/);
    expect(b.status).toBe("hold");
  });
});

describe("dates we can't be sure of", { timeout: 20_000 }, () => {
  it.each(["Easter weekend", "a weekend in March", "the weekend after next", "in March", "next Friday to Sunday", "sometime next week", "Valentine weekend in February", "around 8 January", "8, 9 and 10 January", "Friday 9 January", "8 to 10 January or 15 to 17 January"])("%s: asks which dates", async (text) => {
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    await say("book");
    expect(await say(text)).toMatch(/^Which exact dates would you like to stay\? </);
    expect(draft().checkIn).toBeUndefined();
  });
  it.each([
    ["first weekend of March", "Fri 5 to Sun 7 March"], ["last weekend of January", "Fri 29 to Sun 31 January"], ["this weekend", "Fri 1 to Sun 3 January"], ["Do you have a room for the second weekend of February?", "Fri 12 to Sun 14 February"],
    ["Can we book 8 to 10 January for my wife's birthday?", "Fri 8 to Sun 10 January"], ["I'd love to come with my mother on 9 January", "Sat 9 January"], ["1 January 2027 and 3 January 2027", "Fri 1 to Sun 3 January"],
  ])("%s: shown back, used after the Yes", async (text, dates) => {
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    expect(await say(text)).toBe(`Do you mean ${dates}? [Yes|Other dates]`);
    expect(draft().checkIn).toBeUndefined();
    expect(site.calls).toHaveLength(0);
    expect(await say("yes")).toBe(dates.includes(" to ") ? `How many guests will stay ${dates}?` : `Arriving ${dates}. How many nights would you like to stay?`);
  });
  it.each([
    ["how about 5 to 7 March?", "Do you mean Fri 5 to Sun 7 March? [Yes|Other dates]"], ["I need a room for two nights from Saturday", "How many guests will stay Sat 2 to Mon 4 January?"],
    ["Is 14 February free?", "Do you mean Sun 14 February? [Yes|Other dates]"], ["do you have rooms this weekend?", "Do you mean Fri 1 to Sun 3 January? [Yes|Other dates]"],
  ])("%s: read, first and at the dates question", async (text, answer) => {
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    expect(await say(text)).toBe(answer);
    tables.conversations[0].context = {};
    await say("book");
    expect(await say(text)).toBe(answer);
  });
  it("more than a year away: the year in every text", async () => {
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    const dates = "Sat 8 to Mon 10 January 2028";
    expect(await say("8 Jan - 10 Jan 2028")).toBe(`How many guests will stay ${dates}?`);
    expect(await say("2")).toContain(`${dates} is free:`);
    await tap("Entire House");
    expect(await say("Ama Mensah")).toContain(`Entire House, ${dates}, 2 guests`);
    await tap("Yes");
    expect(await tap("Other card")).toContain(`Entire House, ${dates} is held for you`);
    expect(await say("cancel")).toContain(`${dates} is still held`);
    tables.conversations[0].context = {};
    expect(await say("8 January 2028")).toContain("Arriving Sat 8 January 2028.");
  });
  it("no, or other dates: asks again", async () => {
    await say("first weekend of March");
    expect(await say("no")).toMatch(/^What dates would you like to stay\?/);
    await say("first weekend of March");
    expect(await tap("Other dates")).toMatch(/^What dates would you like to stay\?/);
  });
  it("a day nearly a year away is shown with its year", async () => {
    expect(await say("I want to come on 1 January for 2 nights")).toBe("Do you mean Sat 1 to Mon 3 January 2028? [Yes|Other dates]");
  });
  it.each(["I'll call you tomorrow", "my birthday is 8 January", "Are you there today?", "is there wifi today?", "is the pool open 8 to 10 January?", "how much is the taxi on Friday?", "what is there to do at the weekend?", "can we check in today?", "are you open on Christmas day?", "I left my bag there on Monday", "I want to book a table for Friday"])("%s: no booking is started", async (text) => {
    const { out, needs } = await ask(text);
    expect(out).toEqual(["A person from our team will answer you here."]);
    expect(needs).toMatchObject({ kind: "needs_person" });
    expect(draft().checkIn).toBeUndefined();
  });
});

describe("a question first, then the open question again", { timeout: 20_000 }, () => {
  const PERSON = "A person from our team will answer you here.";
  const steps: [string, string[], RegExp][] = [
    ["dates", ["book"], /^What dates would you like to stay\?/],
    ["nights", ["book", "8 January"], /^Arriving Fri 8 January\. How many nights/],
    ["guests", ["8 to 10 January"], /^How many guests will stay Fri 8 to Sun 10 January\?/],
    ["option", ["8 to 10 January", "2"], /Which would you like\?/],
    ["name", ["8 to 10 January", "2", "entire house"], /^What name should the booking be under\?/],
    ["confirm", ["8 to 10 January", "2", "entire house", "Ama Mensah"], /Shall we go ahead\?/],
    ["method", ["8 to 10 January", "2", "entire house", "Ama Mensah", "yes"], /^How would you like to pay\?/],
  ];
  it.each(steps)("at %s", async (_step, before, again) => {
    for (const text of before) await say(text);
    const { ask: open, checkIn, checkOut, guests, rooms, name } = draft();
    for (const text of ["is there wifi today?", "do you have wifi", "what time is breakfast on Sunday?", "is the beach safe for 2 kids?", "how much is dinner?", "what is there to do at the weekend?", "can we check in today?", "can we arrive on Friday around 3pm?", "are you open on Christmas day?", "can we get the room early on Friday?", "I left my bag there on Monday", "let me think"]) {
      const { out, needs } = await ask(text);
      expect(out[0], text).toBe(PERSON);
      expect(out[1], text).toMatch(again);
      expect(out).toHaveLength(2);
      expect(needs).toMatchObject({ kind: "needs_person" });
      expect(draft()).toMatchObject(JSON.parse(JSON.stringify({ ask: open, checkIn, checkOut, guests, rooms, name })));
    }
    process.env.ANTHROPIC_API_KEY = "k";
    ai.mockResolvedValueOnce({ intent: "answer", reply: "Yes, there is Wi-Fi.", extracted: {} });
    const { out, needs } = await ask("do you have wifi");
    expect(out[0]).toBe("Yes, there is Wi-Fi.");
    expect(out[1]).toMatch(again);
    expect(needs).toBeUndefined();
  });
  it.each(["we will arrive Friday at 6pm", "we arrive on Friday around 3pm"])("%s: with the dates known, no other dates", async (text) => {
    for (const before of ["8 to 10 January", "2", "entire house", "Ama Mensah"]) {
      await say(before);
      const { out, needs } = await ask(text);
      expect(out[0]).toBe(PERSON);
      expect(needs).toMatchObject({ kind: "needs_person" });
      expect(draft()).toMatchObject({ checkIn: "2027-01-08", checkOut: "2027-01-10" });
    }
  });
  it.each([...steps, ["held", ["8 to 10 January", "2", "entire house", "Ama Mensah", "yes", "momo"], / is held for you for 30 minutes/] as (typeof steps)[number]])("at %s: a person when asked for one, and no question gets only the step or the link", async (step, before, again) => {
    for (const text of before) await say(text);
    const known = () => JSON.stringify({ ...draft(), lastId: 0 });
    const was = known();
    for (const text of ["I want a person", "I need a person", "can someone call me", "human", "agent", "staff please", "manager", "a person", "I'd rather talk to somebody", "Can I speak with the owner?"]) {
      const { out, needs } = await ask(text);
      expect(out, text).toEqual([PERSON]);
      expect(needs, text).toMatchObject({ kind: "needs_person" });
      expect(known(), text).toBe(was);
    }
    const questions = [
      "can I pay at the property?", "can I pay at the hotel?", "can I pay on check-in?", "can I book with my dog?", "can I book a room with a balcony?", "can I pay half now", "may we bring a cake", "who will meet us", "why is it so far", "will it rain", "any balcony?",
      "is there a discount for 3 nights?", "do you have a generator", "can I cancel on the day?", "can I change the booking for free?", "Hello, are you real?", "ok?", "Thanks, is parking included", "does the price include breakfast", "could we get married there", "Ama Mensah, is that fine with a dog?", "can I change rooms later", "what do I get for that price", "can 3 people stay in one room?",
      "is there a second room?", "are the rooms next to each other?", "could we have 2 rooms next to each other?", "can we get 2 rooms next to each other?", "can we stay after checkout?", "is there a place to stay before check-in?", "is this the last room?", "can we stay 2 nights after checkout?",
      "is there a room at the end of the house?", "is either room free?", "how much is the second room?", "is there a 2nd room?", "may we have the room next to the house", "can we be 6 with a baby?", "can we come with a baby?", "can we be 3 with 1 child?", "can we stay with our kids?", "is it a full house?", "can we have the whole place to us?",
    ];
    for (const withAI of [false, true]) {
      if (withAI) process.env.ANTHROPIC_API_KEY = "k";
      for (const [i, text] of questions.entries()) {
        // Whatever the AI takes it for.
        if (withAI) ai.mockResolvedValueOnce({ intent: ["book", "link", "cancel", "change", "paid", "person", "unknown", "answer"][i % 8], reply: "Yes, you can pay at the property.", extracted: {} });
        const { out, needs } = await ask(text);
        expect(out[0], text).toBe(PERSON);
        expect(out.at(-1), text).toMatch(again);
        expect(out, text).toHaveLength(2);
        expect(needs, text).toMatchObject({ kind: "needs_person" });
        expect(known(), `${step}: ${text}`).toBe(was);
      }
    }
    expect(site.bookings).toHaveLength(step === "held" ? 1 : 0);
  });
  const ENQUIRIES = [
    "Pls I wanted to find out about 15 to 17 January", "I want to find out about 15 to 17 January", "I'd like to know about 15 to 17 January", "I am asking about 15 to 17 January",
    "enquiring about 15 to 17 January", "I need info on 15 to 17 January", "Hello, I have a question about 15 to 17 January", "just checking on 15 to 17 January", "inquiry regarding 15 to 17 January", "let me know about 15 to 17 January", "Hi im asking about 15th to 17th January", "about 15 to 17 January",
  ];
  const HELD_STEP = ["held", ["8 to 10 January", "2", "entire house", "Ama Mensah", "yes", "momo"], / is held for you for 30 minutes/] as (typeof steps)[number];
  // Anything a guest may ask, whatever the step: nothing in the booking moves, and the answer is never only the step.
  it.each([...steps, HELD_STEP])("at %s: no question changes anything", async (step, before, again) => {
    for (const text of before) await say(text);
    const kept = () => {
      const { ask: open, checkIn, checkOut, guests, rooms, name, hold } = draft();
      return JSON.stringify({ open, checkIn, checkOut, guests, rooms, name, hold });
    };
    const was = kept();
    const toPerson = [
      "do u allow smoking", "do dogs allowed", "do u accept bitcoin", "do men cook", "do dogs bother anyone", "u have parking", "u allow dogs", "pls do u have a generator", "plz is there a fan", "does it rain", "can u cook for us", "r u near the beach", "dont u have a pool", "wat time is lunch", "du you have towels", "possible to smoke inside",
      "what does a week cost?", "how much for christmas?", "how much next month?", "what does a month cost", "price for christmas", "do you have a cot for 1 child?", "is the 2nd bed big?", "Kofi?", "are 3 people too many", "could it be under another name?", "is 5 ok?", "Entire house?",
      "hi there can it be 4 people", "boss can it be 4 people", "and 4 people can stay", "4 people can stay", "dear is it ok to cancel", "chale can we be 3 people", "my friend are 4 people ok", "gud morning do 4 people fit", "good day 4 people ok", "morning u have 2 rooms", "Kwame can it be 2 rooms", "oga can 4 people fit", "good day sir will 4 people be ok", "so 4 people can come", "4 people will it be a problem", "do 4 people pay more",
    ];
    for (const text of toPerson) {
      const { out, needs } = await ask(text);
      expect(out[0], text).toBe(PERSON);
      expect(out.at(-1), text).toMatch(step === "dates" ? /^(?:What|Which exact) dates would you like to stay\?/ : again);
      expect(needs, text).toMatchObject({ kind: "needs_person" });
      expect(kept(), text).toBe(was);
    }
    // With an answer of their own: the price, the way to pay, the buttons.
    const answered = [
      ...["", "good day ", "evening ", "morning ", "gud morning ", "my friend ", "boss ", "dear ", "abeg ", "chale ", "hi there ", "helo ", "Good morning my brother ", "ei massa "].map((front) => `${front}is one night possible`), "one night is it possible", "one night possible", "one night can?", "good day can we do 3 nights", "boss will 15 to 17 January be free", "good evening 15 to 17 January available",
      ...ENQUIRIES.slice(0, -1),
      "is one night possible?", "can we do 3 nights?", "is 15 to 17 January free?", "how much for 15 to 17 January?", "can we be 4 people 8 to 10 January?", "can I book 2 rooms for 15 to 17 January for 3 people?", "can we stay until the 12th?", "We'd like 15 to 17 January for 4. Is breakfast included?", "can I change my dates?", "can we change to 15 to 17 January?",
      "can I cancel my booking?", "can you cancel?", "can I pay by card?", "can I pay with momo?", "how do I pay?", "how much is it?", "how much for 3 nights?", "price for 3 nights", "can I book a room?", "can I see photos of the rooms?", "is 8 January 2026 free?", "yes?", "no?", "3?",
    ];
    for (const text of answered) {
      const { out } = await ask(text);
      expect(out.length, text).toBeGreaterThan(0);
      expect(kept(), text).toBe(was);
    }
    expect(calls("cancel")).toHaveLength(0);
    expect(site.bookings.map((b) => b.status)).toEqual(step === "held" ? ["hold"] : []);
  });
  it.each(ENQUIRIES)("%s: the dates are shown back, not asked for again", async (text) => {
    for (const before of [[], ["book"], ["8 January"]]) {
      tables.conversations = [];
      for (const b of before) await say(b);
      const { out } = await ask(text);
      expect(out.at(-1), before.join()).toBe("Do you mean Fri 15 to Sun 17 January? [Yes|Other dates]");
      expect(draft().checkOut).toBeUndefined();
    }
    expect(await say("yes")).toBe("How many guests will stay Fri 15 to Sun 17 January?");
  });
  it("roughly a day is still asked back", async () => {
    await say("book");
    for (const text of ["around 15 January", "about 15 January", "around 15 to 17 January"]) expect(await say(text), text).toMatch(/^Which exact dates/);
  });
  it("one night asked about: its price or shown back, the stay is not cut", async () => {
    await say("8 January");
    expect(await say("is one night possible?")).toBe("Do you mean Fri 8 to Sat 9 January? [Yes|Other dates]");
    expect(await say("no")).toBe("Arriving Fri 8 January. How many nights would you like to stay?");
    await say("2");
    for (const text of ["2", "entire house", "Ama Mensah", "yes"]) {
      const { out } = await ask("is one night possible?");
      expect(out[0]).toContain("For Fri 8 to Sat 9 January:");
      expect(out).toHaveLength(2);
      expect(draft()).toMatchObject({ checkIn: "2027-01-08", checkOut: "2027-01-10" });
      await say(text);
    }
  });
  it("after the link ended: a question keeps the stay that can be booked again", async () => {
    await toHold();
    vi.setSystemTime(new Date("2027-01-02T12:40:00Z"));
    await say("I paid");
    for (const text of ["can I change my dates?", "how much is it?", "is 15 to 17 January free?", "can you cancel my booking?", "do u allow smoking", "how much for christmas?"]) {
      expect((await ask(text)).out.at(-1), text).toMatch(/^That payment link has ended/);
      expect(draft(), text).toMatchObject({ ask: "ended", checkIn: "2027-01-08", checkOut: "2027-01-10", guests: 2, rooms: 3, name: "Ama Mensah" });
    }
  });
  it("a name only when it looks like one", async () => {
    for (const text of ["8 to 10 January", "2", "entire house"]) await say(text);
    for (const text of ["dogs allowed", "men cook here", "u allow smoking", "Ama Kofi Yaw Esi Abena"]) expect((await ask(text)).out, text).toEqual([PERSON, "What name should the booking be under?"]);
    const none = ["Good morning dear", "Noted boss", "Received", "Continue", "Proceed", "God bless", "Boss", "Dear", "Madam please", "Hot water", "Air conditioning", "Sea view", "Mosquito nets", "Extra bed", "Baby cot", "Quiet place", "Generator power", "Electricity stable", "Hot Water", "Merry Christmas", "Happy New Year", "Hot Tub", "Air Condition", "Well done"];
    for (const text of none) expect((await ask(text)).out, text).toEqual([PERSON, "What name should the booking be under?"]);
    expect(draft().name).toBeUndefined();
    expect(await say("Will Smith")).toContain("for Will Smith.");
  });
  it("a name we can't be sure of is asked back", async () => {
    for (const text of ["8 to 10 January", "2", "entire house"]) await say(text);
    const back = (name: string) => `Should the booking be under ${name}? [Yes|Another name]`;
    expect(await say("sunset lounge")).toBe(back("sunset lounge"));
    const old = meta.sent.at(-1)!;
    expect((await ask("do u allow smoking")).out).toEqual([PERSON, back("sunset lounge")]);
    expect(await tap("Another name")).toBe("What name should the booking be under?");
    expect(await say("kofi")).toBe(back("kofi"));
    expect(await say("no")).toBe("What name should the booking be under?");
    expect(await say("Kofi")).toBe(back("Kofi"));
    // The button of another name agrees to nothing.
    meta.sent.push(old);
    expect(await tap("Yes")).toBe(back("Kofi"));
    expect(draft().name).toBeUndefined();
    expect(await say("yes")).toContain("for Kofi. The total is");
  });
  it.each(["Ama", "ama mensah", "Patience Best", "my name is kofi", "Akosua Owusu-Ansah"])("%s: taken at once", async (text) => {
    for (const before of ["8 to 10 January", "2", "entire house"]) await say(before);
    expect(await say(text)).toMatch(/The total is GH₵4,000\. Shall we go ahead\?/);
  });
  it("how to pay is known: said, then the step again", async () => {
    for (const text of ["book", "8 to 10 January", "2", "entire house", "Ama Mensah"]) {
      await say(text);
      for (const q of ["can I pay by card?", "how do I pay?", "do you accept mobile money?"]) expect((await ask(q)).out[0], q).toMatch(/^You can pay with Mobile Money or a card/);
    }
    await say("yes");
    expect(await say("how do I pay?")).toMatch(/^How would you like to pay\?/);
    const link = await say("momo");
    expect(await say("can I pay by momo?")).toBe(`${T.methods}\n${link}`);
    expect(await say("how do I pay?")).toBe(link);
    expect(await say("how much is it per night?")).toBe(`For Fri 8 to Sun 10 January:\nEntire House: GH₵2,000 a night, GH₵4,000 in total\n${link}`);
    expect((await ask("is 15 to 17 January free?")).out).toEqual([PERSON, link]);
    expect((await ask("is there space for 5 people?")).out).toEqual([PERSON, link]);
  });
  it("one more night is added to the stay", async () => {
    await say("8 to 10 January");
    expect(await say("can I stay one more night?")).toMatch(/^For Fri 8 to Mon 11 January:\n1 Room: [\s\S]*\nHow many guests will stay Fri 8 to Sun 10 January\?$/);
    expect(await say("one more night please")).toBe("How many guests will stay Fri 8 to Mon 11 January?");
  });
  it.each(steps.slice(3).concat([["held", ["8 to 10 January", "2", "entire house", "Ama Mensah", "yes", "momo"], / is held for you for 30 minutes/]]))("at %s: the price of something else is no price we know", async (step, before, again) => {
    for (const text of before) await say(text);
    const known = () => JSON.stringify({ ...draft(), lastId: 0 });
    const was = known();
    for (const text of [
      "how much is it for a week?", "what is the cost for a week", "what does a week cost?", "how much for a month?", "how much is it for christmas?", "how much for a day visit?", "price for a week", "how much per week?", "how much for 2 months?", "how much for 10 days?", "how much for easter?",
      "how much is another night?", "how much for 4 people?", "what is the price for 5 guests?", "how much per person?", "how much for the holidays?", "what would a weekend in March cost?", "how much is the house for christmas?",
    ]) {
      const { out, needs } = await ask(text);
      expect(out[0], text).toBe(PERSON);
      expect(out[1], text).toMatch(again);
      expect(out, text).toHaveLength(2);
      expect(needs, text).toMatchObject({ kind: "needs_person" });
      expect(known(), text).toBe(was);
    }
    for (const n of [7, 10]) {
      const { out, needs } = await ask(`how much for ${n} people?`);
      expect(out[0]).toBe(T.tooMany(n));
      expect(out[1]).toMatch(again);
      expect(needs).toMatchObject({ kind: "needs_person" });
    }
    for (const text of ["how much is it?", "what is the price?", "how much per night?", "How much is it for 2 people?", "what's the total cost", "how much will it be for the stay?", "price please", "how much for a night?"]) {
      const { out, needs } = await ask(text);
      expect(out.join(), text).toContain("GH₵4,000");
      expect(needs, text).toBeUndefined();
    }
    if (step === "held") expect((await ask("how much for one night?")).out[0]).toBe(PERSON);
    else {
      const { out } = await ask("how much for one night?");
      expect(out[0]).toContain("For Fri 8 to Sat 9 January:");
      expect(out[1]).toMatch(again);
      expect(draft()).toMatchObject({ checkIn: "2027-01-08", checkOut: "2027-01-10" });
    }
  });
  it("the price for other nights or dates is shown, and the booking stays as it is", async () => {
    expect(await say("how much for 8 to 10 January?")).toMatch(/^For Fri 8 to Sun 10 January:\n1 Room: [\s\S]*Entire House: GH₵2,000 a night, GH₵4,000 in total\nDo you mean Fri 8 to Sun 10 January\? \[Yes\|Other dates\]$/);
    await say("yes");
    expect(await say("how much for one week?")).toMatch(/^For Fri 8 to Fri 15 January:\n1 Room: [\s\S]*GH₵14,000 in total\nHow many guests will stay Fri 8 to Sun 10 January\?$/);
    await say("2");
    await say("entire house");
    expect(await say("how much for 3 nights?")).toBe("For Fri 8 to Mon 11 January:\nEntire House: GH₵2,000 a night, GH₵6,000 in total\nWhat name should the booking be under?");
    expect(await say("Is 15 to 17 January free?")).toBe("For Fri 15 to Sun 17 January:\nEntire House: GH₵2,000 a night, GH₵4,000 in total\nWhat name should the booking be under?");
    site.taken = ["2027-01-15"];
    expect((await ask("Is 15 to 17 January free?")).out).toEqual([PERSON, "What name should the booking be under?"]);
  });
  it("the price for a group, before the guests are known", async () => {
    await say("8 to 10 January");
    expect(await say("how much for 4 people?")).toMatch(/^For Fri 8 to Sun 10 January:\n2 Rooms: [^\n]*\nEntire House: [^\n]*\nHow many guests/);
    expect(await say("how much is the entire house?")).toMatch(/^For Fri 8 to Sun 10 January:\nEntire House: [^\n]*\nHow many guests/);
    expect((await ask("how much for 10 people?")).out).toEqual([T.tooMany(10), "How many guests will stay Fri 8 to Sun 10 January?"]);
    tables.conversations = [];
    expect((await ask("how much for 10 people?")).out).toEqual([T.tooMany(10)]);
    expect((await ask("how much is it for a week?")).out).toEqual([PERSON]);
  });
  it("dates next to such a question are kept, after the person", async () => {
    for (const text of ["is there a second room for 8 to 10 January?", "are the rooms next to each other 8 to 10 January?", "can we come 8 to 10 January with a baby?"]) {
      tables.conversations = [];
      const { out, needs } = await ask(text);
      expect(out, text).toEqual([PERSON, "Do you mean Fri 8 to Sun 10 January? [Yes|Other dates]"]);
      expect(needs, text).toMatchObject({ kind: "needs_person" });
    }
  });
  it.each(["is there a second room?", "are the rooms next to each other?", "could we have 2 rooms next to each other?", "can we stay after checkout?", "is there a place to stay before check-in?", "can we be 6 with a baby?"])("a new guest: %s", async (text) => {
    expect(await ask(text)).toMatchObject({ out: [PERSON], needs: { kind: "needs_person" } });
  });
  it.each(["is the house available for christmas?", "do you have rooms for the holidays?", "do you have a room next Friday?", "is the house free after Easter?", "do you have rooms in the first week of March?", "is the house free after 8 January?", "do you have a room before the 10th?"])("%s: a person, then which exact dates", async (text) => {
    const { out, needs } = await ask(text);
    expect(out).toEqual([PERSON, expect.stringMatching(/^Which exact dates would you like to stay\?/)]);
    expect(needs).toMatchObject({ kind: "needs_person" });
  });
  it("6 with a baby is no count of 1", async () => {
    await say("8 to 10 January");
    expect((await ask("6 with a baby")).out).toEqual([PERSON, "How many guests will stay Fri 8 to Sun 10 January?"]);
    expect(draft().guests).toBeUndefined();
  });
  it("one person is one guest", async () => {
    await say("8 to 10 January");
    expect(await say("1 person")).toContain("Which would you like?");
    expect(draft().guests).toBe(1);
  });
  it("dates with a question about them: the question first, then the dates", async () => {
    const { out, needs } = await ask("can I book 8 to 10 January with my dog?");
    expect(out).toEqual([PERSON, "Do you mean Fri 8 to Sun 10 January? [Yes|Other dates]"]);
    expect(needs).toMatchObject({ kind: "needs_person" });
    expect(await say("yes")).toBe("How many guests will stay Fri 8 to Sun 10 January?");
  });
  it("a question under the site's ready-made text", async () => {
    const text = "Hello Aracuya, I'd like to book.\nRoom: 2 Rooms\nCheck-in: Fri, Jan 8, 2027\nCheck-out: Sun, Jan 10, 2027\nGuests: 4\nName: Kofi Asante\nCan I bring my dog?";
    const { out, needs } = await ask(text);
    expect(out[0]).toBe(PERSON);
    expect(out[1]).toMatch(/2 Rooms, Fri 8 to Sun 10 January, 4 guests, for Kofi Asante/);
    expect(needs).toMatchObject({ kind: "needs_person" });
  });
  it("paid just before the message: booked, and what they ask still reaches a person", async () => {
    for (const [text, more] of [["I need a person", 1], ["can I bring my dog?", 1], ["did you get my payment?", 0], ["ok", 0]] as const) {
      resetWorld();
      vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
      const b = await toHold();
      pay(b.bookingId);
      vi.setSystemTime(new Date("2027-01-02T12:40:00Z"));
      const { out, needs } = await ask(text);
      expect(out.filter((m) => m.includes("you're booked:")), text).toHaveLength(1);
      expect(out.filter((m) => m === PERSON), text).toHaveLength(more);
      expect(!!needs, text).toBe(!!more);
    }
  });
  it("remarks at the name question are no name", async () => {
    for (const text of ["8 to 10 January", "2", "entire house"]) await say(text);
    for (const text of ["brb", "too much", "sounds expensive", "free cancellation", "let me think"]) expect(await say(text), text).toBe(`${PERSON}\nWhat name should the booking be under?`);
    expect(await say("what is the price")).toBe("For Fri 8 to Sun 10 January:\nEntire House: GH₵2,000 a night, GH₵4,000 in total\nWhat name should the booking be under?");
  });
  it("the price before the nights", async () => {
    await say("arriving 8 January");
    expect(await say("what is the price")).toBe("The price depends on your dates. Arriving Fri 8 January. How many nights would you like to stay?");
  });
  it("dates and a question in one message: the question first, the rest used after the Yes", async () => {
    const { out, needs } = await ask("We'd like to book 8 to 10 January for 2. Is breakfast included?");
    expect(out[0]).toBe(PERSON);
    expect(out[1]).toBe("Do you mean Fri 8 to Sun 10 January? [Yes|Other dates]");
    expect(needs).toMatchObject({ kind: "needs_person" });
    expect(await say("yes")).toMatch(/^Fri 8 to Sun 10 January is free:/);
    expect(draft()).toMatchObject({ guests: 2, ask: "option" });
  });
  it("a paid guest's questions and goodbyes are no change", async () => {
    const b = await toHold();
    pay(b.bookingId);
    await postReport(paidReport(b));
    for (const text of ["what time is breakfast on Sunday?", "is there wifi today?", "we arrive on Friday at 5pm", "we arrive on Friday around 3pm", "we will arrive Friday at 6pm", "what is there to do at the weekend?", "can we check in today?", "I left my bag there on Monday", "do you have towels for 3 people?"]) {
      const { out, needs } = await ask(text);
      expect(out, text).toEqual([PERSON]);
      expect(needs).toMatchObject({ kind: "needs_person", bookingId: b.bookingId });
    }
    expect(await ask("see you Friday!")).toEqual({ out: ["We look forward to seeing you."], needs: undefined });
    expect(await ask("I want to change my dates")).toMatchObject({ out: [expect.stringContaining("Your booking stays as it is")] });
  });
});

it("a paid guest can book another stay", async () => {
  const b = await toHold();
  pay(b.bookingId);
  await postReport(paidReport(b));
  expect(await say("I want to book 15 to 17 January")).toBe("How many guests will stay Fri 15 to Sun 17 January?");
});

describe("the site's error codes", { timeout: 20_000 }, () => {
  const keys = () => calls("hold").map((c) => c.body!.idempotency_key);
  it("timeout: the same key again, one hold", async () => {
    await toPayment();
    site.next = ["timeout"];
    expect(await tap("MoMo or Ghana card")).toContain("held for you");
    expect(new Set(keys()).size).toBe(1);
    expect(site.bookings).toHaveLength(1);
  });
  it("no answer twice: a person follows up; the guest's next try uses the same key", async () => {
    await toPayment();
    site.next = ["timeout", "upstream"];
    const { out, needs } = await press("MoMo or Ghana card");
    expect(out).toEqual(["We couldn't get your payment link ready. A person from our team will write to you here."]);
    expect(needs).toMatchObject({ kind: "needs_person" });
    expect(await tap("MoMo or Ghana card")).toContain("held for you");
    expect(new Set(keys()).size).toBe(1);
  });
  it("double tap: one hold, one link", async () => {
    await toPayment();
    const from = meta.sent.length;
    await Promise.all([press("MoMo or Ghana card"), press("MoMo or Ghana card")]);
    expect(site.bookings.map((b) => b.status)).toEqual(["hold"]);
    expect(meta.sent.slice(from).map(shown)).toEqual([expect.stringContaining(site.bookings[0].payUrl)]);
    expect(draft()).toMatchObject({ hold: { bookingId: site.bookings[0].bookingId } });
  });
  it("double tap on the other way to pay: one new hold, one link", async () => {
    await toHold();
    const from = meta.sent.length;
    await Promise.all([press("Other card"), press("Other card")]);
    expect(site.bookings.map((b) => b.status)).toEqual(["released", "hold"]);
    expect(meta.sent.slice(from).map(shown)).toEqual([expect.stringMatching(/^Please don't use the old payment link/)]);
  });
  it("double tap back to a way used before: still one hold and one link", async () => {
    await toHold();
    await tap("Other card");
    const from = meta.sent.length;
    await Promise.all([press("MoMo or Ghana card"), press("MoMo or Ghana card")]);
    expect(site.bookings.map((b) => b.status)).toEqual(["released", "released", "hold"]);
    expect(meta.sent.slice(from)).toHaveLength(1);
  });
  it("still busy: waits for the same key", async () => {
    await toPayment();
    site.next = ["in_progress", "in_progress"];
    expect(await tap("MoMo or Ghana card")).toContain("held for you");
    expect(new Set(keys()).size).toBe(1);
  });
  it("key used: a new key", async () => {
    await toPayment();
    site.next = ["key_used"];
    expect(await tap("MoMo or Ghana card")).toContain("held for you");
    expect(new Set(keys()).size).toBe(2);
  });
  it.each([
    ["rate_limited", "That was a lot of tries in a short time. Please wait about 10 minutes, then choose how to pay again.", false],
    ["replaced", "We're using your newest choice.", false],
    ["invalid", "We couldn't get your payment link ready. A person from our team will write to you here.", true],
    ["unauthorized", "We couldn't get your payment link ready. A person from our team will write to you here.", true],
    ["not_configured", "We couldn't get your payment link ready. A person from our team will write to you here.", true],
  ])("%s", async (code, text, needsPerson) => {
    await toPayment();
    site.next = [code];
    const { out, needs } = await press("MoMo or Ghana card");
    expect(out).toEqual([text]);
    expect(!!needs).toBe(needsPerson);
  });
  it("taken in the last second: says so and offers others", async () => {
    await toPayment();
    site.taken = ["2027-01-08", "2027-01-09"];
    expect(await tap("MoMo or Ghana card")).toMatch(/^Sorry, Fri 8 to Sun 10 January has just been taken\. These dates are free/);
  });
  it("site down: a person follows up, for prices, links and cancelling", async () => {
    site.down = true;
    expect(await ask("8 to 10 January")).toMatchObject({ out: ["We can't check that at the moment. A person from our team will write to you here."], needs: { kind: "needs_person" } });
    site.down = false;
    await say("8 to 10 January");
    await say("2");
    await tap("1 Room");
    await say("Ama Mensah");
    await tap("Yes");
    await tap("Other card");
    site.down = true;
    for (const text of ["I paid", "cancel", "send the link"]) expect((await ask(text)).needs).toMatchObject({ kind: "needs_person", bookingId: site.bookings[0].bookingId });
  });
});

describe("someone who filled in the site's form", () => {
  const form = (over: string[] = []) => {
    tables.conversations = [{ id: "c1", hotel_id: HOTEL_ID, phone: PHONE, guest_name: "Ama", guest_state: "lead", step: "idle", context: {} }];
    const params = ["Ama", "the Entire House", "8 to 10 January", "GH₵4,000", "https://aracuya.com/reserve/x"];
    over.forEach((v, i) => (params[i] = v));
    tables.chat_messages = [{ id: "m1", hotel_id: HOTEL_ID, conversation_id: "c1", message_type: "template", created_at: "2027-01-02T11:00:00Z", raw_payload: { template: { name: "booking_request_received", bodyParams: params }, booking_ref: "ARC-SITE0001" } }];
  };
  it("is known: no greeting from zero, only the guests are missing", async () => {
    form();
    expect(await say("Hello")).toBe("Hello Ama, we have your request for the Entire House, Fri 8 to Sun 10 January. How many guests will stay Fri 8 to Sun 10 January?");
    expect(await say("2 adults and 1 child")).toMatch(/^Entire House, Fri 8 to Sun 10 January, 3 guests, for Ama\. The total is GH₵4,000/);
  });
  it("sold out by now: says so", async () => {
    form(["there"]);
    site.taken = ["2027-01-08", "2027-01-09"]; // the form is an hour old: no longer their own hold
    expect(await say("yes")).toMatch(/^Hello, we have your request for the Entire House, Fri 8 to Sun 10 January\. Sorry, .* is already taken/);
  });
  const LINK = "<https://aracuya.com/reserve/x>";
  const known = "we have your request for the Entire House, Fri 8 to Sun 10 January.";
  it("a first message only a person can answer doesn't use up what we know", async () => {
    form();
    expect((await ask("Hello, is the booking ok?")).needs).toMatchObject({ kind: "needs_person" });
    expect(await say("Hi")).toBe(`Hello Ama, ${known} How many guests will stay Fri 8 to Sun 10 January?`);
  });
  it("their own hold is not \"taken\": points to the link they have", async () => {
    form();
    vi.setSystemTime(new Date("2027-01-02T11:20:00Z"));
    site.taken = ["2027-01-08", "2027-01-09"];
    const text = `Hello Ama, ${known} You can pay with this link. ${LINK}`;
    expect(await say("Hello")).toBe(text);
    expect(await say("Hi")).toBe(text);
    expect(await say("2 guests")).toBe(text);
    // Other dates are still just taken.
    expect(await say("9 to 11 January")).toMatch(/^Hello Ama, .* Sorry, Sat 9 to Mon 11 January is already taken/);
  });
  it.each(["can you send the link again", "I want to pay"])("%s: their own link, first and later", async (text) => {
    form();
    expect(await say(text)).toBe(`Hello Ama, ${known} You can pay with this link. ${LINK}`);
    await say("Hi");
    expect(await say(text)).toBe(`This is for the Entire House, Fri 8 to Sun 10 January. You can pay with this link. ${LINK}`);
  });
  it("says they paid on the site: a person checks, with the site's booking ref", async () => {
    form();
    expect((await ask("I paid")).needs).toMatchObject({ bookingId: "ARC-SITE0001" });
  });
  it("the site's ready-made text", async () => {
    const text = "Hello Aracuya, I'd like to book.\nRoom: 2 Rooms\nCheck-in: Fri, Jan 8, 2027\nCheck-out: Sun, Jan 10, 2027\nGuests: 4\nName: Kofi Asante";
    expect(await say(text)).toMatch(/2 Rooms, Fri 8 to Sun 10 January, 4 guests, for Kofi Asante\. The total is GH₵2,700/);
  });
});

it("a site booking (source null) gets the booked message once too", async () => {
  const b = { ...(await toHold()), bookingId: "ARC-SITE0002", phone: "233240000009" };
  await postReport(paidReport(b, null));
  await postReport(paidReport(b, null));
  expect(meta.sent.filter((m) => m.to === "233240000009").map(shown)).toEqual(["{stay_booked: Ama / Entire House / Fri 8 to Sun 10 January}"]);
});

describe("questions and free text", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "k";
  });
  const answers = (intent: string, reply = "", extracted = {}) => ai.mockResolvedValueOnce({ intent, reply, extracted });

  it("rooms: picture and text, without a price", async () => {
    const { out } = await ask("show me the rooms");
    expect(out[0]).toBe("(image)");
    expect(out[1]).toMatch(/A quiet house[\s\S]*Entire House up to 6\. \[Book a stay\|Talk to a person\]$/);
    expect(out[1]).not.toMatch(/111|GH/);
  });
  it("answers from the facts, in the middle of a booking, and goes on", async () => {
    await say("8 to 10 January");
    answers("answer", "Yes, there is a rain shower.");
    expect(await say("Is there a shower?")).toBe("Yes, there is a rain shower.\nHow many guests will stay Fri 8 to Sun 10 January?");
    expect(ai.mock.calls[0][1]).not.toMatch(/GHS|GH₵|111/);
    expect(await say("2")).toContain("Which would you like?");
  });
  it.each([
    ["answer", "The room is 900 cedis a night."],
    ["answer", "Breakfast is included."],
    ["answer", "The wifi password is on the fridge."],
    ["answer", "Those dates are available."],
    ["unknown", "I'm not sure."],
  ])("%s, %s → a person", async (intent, reply) => {
    answers(intent, reply);
    expect(await ask("a question")).toEqual({ out: ["A person from our team will answer you here."], needs: { kind: "needs_person", reason: 'Asks: "a question"' } });
  });
  it("the AI fails: a person", async () => {
    ai.mockRejectedValueOnce(new Error("overloaded"));
    expect((await ask("hmm")).needs).toMatchObject({ kind: "needs_person" });
  });
  it("dates only the AI could read go through the site like typed ones", async () => {
    answers("book", "", { check_in: "2027-01-08", check_out: "2027-01-10", guests: 2 });
    expect(await say("la semaine prochaine, du vendredi au dimanche, à deux")).toBe("Do you mean Fri 8 to Sun 10 January? [Yes|Other dates]");
    expect(await tap("Yes")).toContain("Which would you like?");
    answers("price", "", { check_in: "2020-01-01" });
    tables.conversations[0].context = {};
    expect(await say("combien?")).toContain("What dates would you like to stay?");
  });
  it("price without dates: asks for the dates", async () => {
    expect(await say("How much is it?")).toMatch(/^What dates would you like to stay\? We'll show you the price/);
  });
  it("a photo or voice note goes to a person, a reaction is left alone", async () => {
    expect((await run({ type: "audio" })).needs).toMatchObject({ reason: "Sent: audio" });
    expect(await run({ type: "reaction" as "text" })).toEqual({ out: [], needs: undefined });
  });
  it("an answer that can't be sent still reaches a person", async () => {
    await say("Hi");
    meta.fail = true;
    expect((await ask("talk to a person")).needs).toMatchObject({ kind: "needs_person" });
  });
  const FACTS = "Name: Aracuya. 1 Room sleeps up to 2 guests. Rain shower, Complimentary Wi-Fi. Check-in is from 3 PM.";
  it.each([
    "Yes, that weekend is free.", "Yes, the house is open that weekend, come along.", "Yes, you can bring your children.", "Yes, airport transfer can be arranged.",
    "Yes, the beach is safe for swimming.", "Parking is free of charge.", "Yes, you can.", "It costs 700.", "See https://evil.example", "We have space for you.", "Yes, there is a gym.", "Oui, bien sûr.",
  ])("safeReply stops: %s", (reply) => expect(safeReply(reply, FACTS)).toBeNull());
  it("safeReply: lets the facts through, but not for a question about something else", () => {
    expect(safeReply("Check-in is from 3 PM. 😀", FACTS)).toBe("Check-in is from 3 PM.");
    expect(safeReply("Yes, there is a rain shower and Wi-Fi.", FACTS)).not.toBeNull();
    expect(safeReply("Yes, 2 guests can use the room.", FACTS, "Can I bring my dog?")).toBeNull();
  });
  it("safeReply: a link's digits and words are no facts", () => {
    const facts = `${FACTS} Here's how to find us: https://maps.app.goo.gl/9zerxQJ4aBhSL2n48`;
    expect(safeReply("Yes, you can check in at 9.", facts)).toBeNull();
    expect(safeReply("Yes, we have a goo app.", facts)).toBeNull();
    expect(safeReply("Find us here: https://maps.app.goo.gl/9zerxQJ4aBhSL2n48", facts)).toBeNull();
    expect(safeReply("Check-in is from 3 PM. How to find us: https://maps.app.goo.gl/9zerxQJ4aBhSL2n48", facts)).not.toBeNull();
    expect(safeReply("Check-in is from 3 PM. https://maps.app.goo.gl/other", facts)).toBeNull();
  });
  it("breakfast hours and house notes are facts once filled in, the wifi password never", async () => {
    answers("answer", "Breakfast is from 7 to 10 AM.");
    expect((await ask("When is breakfast?")).needs).toMatchObject({ kind: "needs_person" });
    Object.assign(tables.hotels[0], { breakfast_hours: "from 7 to 10 AM", house_notes: "Children are welcome.", wifi_password: "sea-breeze" });
    answers("answer", "Breakfast is from 7 to 10 AM.");
    expect(await say("When is breakfast?")).toBe("Breakfast is from 7 to 10 AM.");
    answers("answer", "Yes, children are welcome.");
    expect(await say("Can we bring our kids?")).toBe("Yes, children are welcome.");
    expect(ai.mock.calls.at(-1)![1]).not.toContain("sea-breeze");
  });
});

it("docs/bot-pay.md lists every text and button", () => {
  const doc = readFileSync("docs/bot-pay.md", "utf8");
  for (const [key, text] of Object.entries(T)) {
    // Of a text with blanks, the longest fixed part.
    const fixed = typeof text === "string" ? text : String(text).match(/`([\s\S]*)`/)![1].split(/\$\{(?:[^{}]|\{[^}]*\})*\}|\\n/).sort((a, b) => b.length - a.length)[0].trim();
    expect(doc, key).toContain(fixed);
  }
  for (const title of Object.values(B)) {
    expect(doc).toContain(`[${title}]`);
    expect(title.length).toBeLessThanOrEqual(20);
  }
});
