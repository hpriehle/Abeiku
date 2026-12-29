import { describe, expect, it } from "vitest";
import { parseSiteMessage, refLine, refMeaning } from "./site-ref";

// The exact texts aracuya.com prefills (its whatsappBookingText and BookingWidget).
const checkout = [
  "Hello Aracuya, I'd like to book and pay by Mobile Money.",
  "",
  "Room: 2 Rooms",
  "Check-in: Fri, Jan 8, 2027",
  "Check-out: Sun, Jan 10, 2027",
  "Nights: 2",
  "Guests: 3",
  "Name: Test Guest",
  "Phone: +233 20 000 0000",
  "Email: guest@example.com",
  "Total: GH₵2,700",
  "Ref: meta-siteboard-rounds",
].join("\n");

describe("parseSiteMessage", () => {
  it("reads the checkout message and its Ref line", () => {
    expect(parseSiteMessage(checkout)).toEqual({
      room: "2 Rooms",
      checkIn: "2027-01-08",
      checkOut: "2027-01-10",
      guests: 3,
      name: "Test Guest",
      totalGhs: 2700,
      siteRef: "meta-siteboard-rounds",
    });
  });

  it("reads the widget message, with and without dates or an ad", () => {
    expect(
      parseSiteMessage("Hello, I'd like to book Entire House at Aracuya from Dec 30, 2026 to Jan 2, 2027. (GH₵2,000/night)\nRef: meta-xmas")
    ).toEqual({ room: "Entire House", checkIn: "2026-12-30", checkOut: "2027-01-02", siteRef: "meta-xmas" });
    expect(parseSiteMessage("Hello, I’d like to book 1 Room at Aracuya. ($45/night)")).toEqual({ room: "1 Room" });
  });

  it("keeps what it can when the guest edited the text", () => {
    const edited = checkout.replace("Fri, Jan 8, 2027", "next friday").replace("Guests: 3", "Guests: a few").replace("2 Rooms", "the big one");
    expect(parseSiteMessage(edited)).toEqual({ name: "Test Guest", totalGhs: 2700, siteRef: "meta-siteboard-rounds" });
    // An impossible date or a stay that ends before it starts gives no dates.
    expect(parseSiteMessage(checkout.replace("Jan 8, 2027", "Feb 31, 2027"))?.checkIn).toBeUndefined();
    expect(parseSiteMessage(checkout.replace("Jan 10, 2027", "Jan 7, 2027"))?.checkOut).toBeUndefined();
  });

  it("is null for anything else and never throws", () => {
    for (const body of [null, undefined, "", "Hi, do you have rooms?", "Ref: meta-x", "Hello, I'd like to book a taxi", "[image]", "(.*+?^${}[]|\\", 42 as unknown as string]) {
      expect(parseSiteMessage(body)).toBeNull();
    }
    expect(() => parseSiteMessage("Hello Aracuya, I'd like to book\nRef:\nTotal: GH₵\nCheck-in: " + "x".repeat(10_000))).not.toThrow();
  });
});

describe("refLine", () => {
  it("finds the Ref line of any message, as written", () => {
    expect(refLine(checkout)).toBe("meta-siteboard-rounds");
    expect(refLine("Hi, is the pool open?\r\nref: 101800 \r\nThanks")).toBe("101800");
    expect(refLine("Hello Aracuya, I have a question.\nRef: 000")).toBe("000");
    for (const none of [null, undefined, "", "Hi", "Ref:", "Ref:\n101", "My ref: 101"]) expect(refLine(none)).toBeUndefined();
  });
});

describe("refMeaning", () => {
  it.each([
    // codes
    ["101", "From: Meta ad, Siteboard rounds", true],
    ["101800", "From: Meta ad, Siteboard rounds, saw GHS 800", true],
    ["1021350", "From: Meta ad, Siteboard loop, saw GHS 1,350", true],
    ["100", "From: Meta ad", true],
    ["200", "From: Instagram", false],
    ["300", "From: Google", false],
    ["400", "From: TikTok", false],
    ["500", "From: ChatGPT", false],
    ["199", "From: Meta ad, Other campaign", true],
    ["999", "From: Other source, Other campaign", true],
    // not an ad
    ["000", "Not from an ad", false],
    ["000800", "Not from an ad, saw GHS 800", false],
    // digits not in the table
    ["701", "From: Unknown source 7, Siteboard rounds", true],
    ["142", "From: Meta ad, unknown campaign 42", true],
    ["201", "From: Instagram, Siteboard rounds", true],
    ["001", "From: No source, Siteboard rounds", true],
    // wrong lengths, and texts that aren't codes
    ["1", "Ref: 1", false],
    ["10180", "Ref: 10180", false],
    ["10180000", "Ref: 10180000", false],
    ["the blue room", "Ref: the blue room", false],
    ["constructor-x", "Ref: constructor-x", false],
    ["-", "Ref: -", false],
    // older texts
    ["meta-siteboard-rounds", "From: Meta ad, Siteboard rounds", true],
    ["meta-xmas", "From: Meta ad, Xmas", true],
    ["ig-siteboard-loop", "From: Instagram, Siteboard loop", true],
    ["chatgpt.com", "From: ChatGPT", false],
    ["meta-jan.p800", "From: Meta ad, Jan, saw GHS 800", true],
    ["p700", "Not from an ad, saw GHS 700", false],
  ])("%s → %s", (ref, label, ad) => {
    expect(refMeaning(ref)).toEqual({ label, ad });
  });
});
