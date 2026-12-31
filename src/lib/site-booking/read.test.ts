import { describe, expect, it } from "vitest";
import { readDates, readFor, readGuests, readIntent, readMethod, readName, readNights, readRooms, readUntil } from "./read";

const TODAY = "2027-01-02"; // a Saturday
const range = (from: string, to?: string) => (to ? { checkIn: from, checkOut: to } : { checkIn: from });

describe("readDates", () => {
  it.each([
    ["8 to 10 January", range("2027-01-08", "2027-01-10")],
    ["from the 8th to the 10th of January", range("2027-01-08", "2027-01-10")],
    ["Fri 8 Jan - Sun 10 Jan", range("2027-01-08", "2027-01-10")],
    ["Jan 8-10", range("2027-01-08", "2027-01-10")],
    ["January 8 to January 10, 2027", range("2027-01-08", "2027-01-10")],
    ["30 December to 2 January", range("2027-12-30", "2028-01-02")],
    ["30 January – 2 February", range("2027-01-30", "2027-02-02")],
    ["08/01/2027 - 10/01/2027", range("2027-01-08", "2027-01-10")],
    ["8/1 to 10/1", range("2027-01-08", "2027-01-10")],
    ["2027-01-08 2027-01-10", range("2027-01-08", "2027-01-10")],
    ["8 January for 3 nights", range("2027-01-08", "2027-01-11")],
    ["1 January", range("2028-01-01")],
    ["from the 8th of January to the 10th", range("2027-01-08", "2027-01-10")],
    ["8 January till 10", range("2027-01-08", "2027-01-10")],
    ["30th January to the 2nd", range("2027-01-30", "2027-02-02")],
    ["January 30 to 2", range("2027-01-30", "2027-02-02")],
    ["28 to 2 March", range("2027-02-28", "2027-03-02")],
    ["30 to 2 January", range("2027-12-30", "2028-01-02")],
    ["8 January to 10 February", range("2027-01-08", "2027-02-10")],
    ["8 January - 2 guests", range("2027-01-08")],
    ["15th to 18th", range("2027-01-15", "2027-01-18")],
    ["Friday the 15th to Monday the 18th", range("2027-01-15", "2027-01-18")],
    ["from the 15th", range("2027-01-15")],
    ["from the 15th for 3 nights", range("2027-01-15", "2027-01-18")],
    ["arriving on the 1st", range("2027-02-01")],
    ["is it on the 1st floor", null],
    ["it's my 30th birthday", null],
    ["Friday to Sunday", range("2027-01-08", "2027-01-10")],
    ["tomorrow for two nights", range("2027-01-03", "2027-01-05")],
    ["tonight", range("2027-01-02")],
    ["next weekend", range("2027-01-08", "2027-01-10")],
    ["8 January 2026", "past"],
    ["10/01/2027 to 8/01/2027", "order"],
    ["10 to 8 January", "order"],
    ["15 to 8 January", "order"],
    ["10 to 8 January 2027", "order"],
    ["31 to 30 March", "order"],
    ["8 to 8 January", "order"],
    ["January 10 to 8", "order"],
    ["10 January to the 8th", "order"],
    ["10 January to 8 January", "order"],
    ["10 February to 8 January 2027", "order"],
    ["15th to 8th", "order"],
    ["8 to 10 January for 2", range("2027-01-08", "2027-01-10")],
    ["31 February", null],
    ["2 people", null],
    ["may I ask something?", null],
    ["my number is 0240000001", null],
  ])("%s", (text, expected) => expect(readDates(text, TODAY)).toEqual(expected));

  it("days alone only when we asked", () => {
    expect(readDates("8 to 10", TODAY)).toBeNull();
    expect(readDates("8 to 10", TODAY, true)).toEqual(range("2027-01-08", "2027-01-10"));
    expect(readDates("8th", TODAY)).toBeNull();
    expect(readDates("8th", TODAY, true)).toEqual(range("2027-01-08"));
    expect(readDates("the 8", TODAY, true)).toEqual(range("2027-01-08"));
    expect(readDates("2 people", TODAY, true)).toBeNull();
    expect(readDates("10 to 8", TODAY, true)).toBe("order");
    expect(readDates("30 to 1", TODAY, true)).toEqual(range("2027-01-30", "2027-02-01"));
  });
});

it("until a day, with the check-in known", () => {
  expect(["until the 12th", "to 12 January", "8th", "8 January", "till 8 February", "from the 12th", "two"].map((t) => readUntil(t, "2027-01-10"))).toEqual(["2027-01-12", "2027-01-12", "order", "order", "2027-02-08", null, null]);
  expect(readUntil("the 2nd", "2027-01-30")).toBe("2027-02-02");
});

it("for N: guests, not nights, dates or times", () => {
  expect(["I want to book 8 to 10 January for 2", "5th to 7th February for 6", "for two, please", "book for 3 from 8 to 10 January"].map(readFor)).toEqual([2, 6, 2, 3]);
  for (const text of ["8 January for 2 nights", "book for 8 to 10 January", "for 8, 9 and 10 January", "for 8 January", "for a week", "for 8-10 January"]) expect(readFor(text), text).toBeNull();
});

it("how to pay, when the message says nothing else", () => {
  for (const text of ["card", "Card", "by card please", "I want to pay by card", "can I pay with card instead?", "Other card", "send me the card link", "Visa"]) expect(readMethod(text), text).toBe("card");
  for (const text of ["momo", "MoMo please", "I'll use mobile money", "Ghana card"]) expect(readMethod(text), text).toBe("momo");
  for (const text of ["I paid by card", "my card was declined", "card or momo", "I can't pay by card", "no card", "cancel", "send me the link"]) expect(readMethod(text), text).toBeNull();
});

it("guests, nights, rooms and names", () => {
  expect(["2 adults and 1 child", "just me", "my wife and I", "family of four", "we are 3", "2", "2 rooms"].map((t) => readGuests(t))).toEqual([3, 1, 2, 4, 3, null, null]);
  expect(["2", "two", "about 4", "2 rooms"].map((t) => readGuests(t, true))).toEqual([2, 2, 4, null]);
  expect([readNights("a week"), readNights("2"), readNights("2", true)]).toEqual([7, null, 2]);
  expect(["entire house", "2 rooms", "one room please", "3", "5 rooms"].map((t) => readRooms(t))).toEqual([3, 2, 1, null, null]);
  expect(readRooms("3", true)).toBe(3);
  expect(["My name is Ama Mensah.", "Nana Akosua Owusu-Ansah", "8 January", "is breakfast included?", "A"].map(readName)).toEqual(["Ama Mensah", "Nana Akosua Owusu-Ansah", null, null, null]);
});

it.each([
  ["I've paid", "paid"], ["payment done", "paid"], ["I have sent the money", "paid"], ["I haven't paid yet", null], ["can I pay when I arrive?", null],
  ["cancel my booking", "cancel"], ["what is your cancellation policy?", null], ["can I cancel later?", null], ["don't cancel", null],
  ["I want to change my dates", "change"], ["the link doesn't work", "link"], ["mobile money", "momo"], ["visa card", "card"], ["I don't have momo", null], ["card", null],
  ["can I talk to someone", "person"], ["how much is it", "price"], ["good morning", "greeting"], ["thanks!", "thanks"], ["yes please", "yes"], ["no", "no"],
  ["I want to book", "book"], ["I want to pay", "link"], ["Hi, how do I pay?", "link"], ["can I pay later?", null], ["can I see photos of the house", "rooms"], ["do you have a pool", null],
])("intent of: %s", (text, intent) => expect(readIntent(text)).toBe(intent));
