import { describe, expect, it } from "vitest";
import { isQuestion, partsOf, readDates, readFor, readGuests, readIntent, readMethod, readName, readNights, readRooms, readStay, readUntil, wantsPerson } from "./read";

const TODAY = "2027-01-02"; // a Saturday
const range = (from: string, to?: string) => (to ? { checkIn: from, checkOut: to } : { checkIn: from });

/** Shown to the guest as "Do you mean …?" first. */
const unsure = (from: string, to?: string) => ({ ...range(from, to), unsure: true });

describe("readDates", () => {
  it.each([
    ["8 to 10 January", range("2027-01-08", "2027-01-10")],
    ["from the 8th to the 10th of January", range("2027-01-08", "2027-01-10")],
    ["Fri 8 Jan - Sun 10 Jan", range("2027-01-08", "2027-01-10")],
    ["Jan 8-10", range("2027-01-08", "2027-01-10")],
    ["January 8 to January 10, 2027", range("2027-01-08", "2027-01-10")],
    ["30 December to 2 January", unsure("2027-12-30", "2028-01-02")],
    ["30 January – 2 February", range("2027-01-30", "2027-02-02")],
    ["08/01/2027 - 10/01/2027", unsure("2027-01-08", "2027-01-10")],
    ["8/1 to 10/1", unsure("2027-01-08", "2027-01-10")],
    ["2027-01-08 2027-01-10", unsure("2027-01-08", "2027-01-10")],
    ["8 January for 3 nights", range("2027-01-08", "2027-01-11")],
    ["1 January", unsure("2028-01-01")],
    ["from the 8th of January to the 10th", range("2027-01-08", "2027-01-10")],
    ["8 January till 10", range("2027-01-08", "2027-01-10")],
    ["30th January to the 2nd", range("2027-01-30", "2027-02-02")],
    ["January 30 to 2", range("2027-01-30", "2027-02-02")],
    ["28 to 2 March", range("2027-02-28", "2027-03-02")],
    ["30 to 2 January", unsure("2027-12-30", "2028-01-02")],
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
    ["next weekend", unsure("2027-01-08", "2027-01-10")],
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
    ["31 February", "vague"],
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

describe("dates: worked out, asked back, or not guessed", () => {
  const THURSDAY = "2026-12-31";
  it.each([
    ["first weekend of March", unsure("2027-03-05", "2027-03-07")], ["1st weekend of march 2027", unsure("2027-03-05", "2027-03-07")], ["last weekend of January", unsure("2027-01-29", "2027-01-31")],
    ["last weekend of February", unsure("2027-02-26", "2027-02-28")], ["the 2nd weekend of January", unsure("2027-01-08", "2027-01-10")], ["this weekend", unsure("2027-01-01", "2027-01-03")],
    ["8 and 10 January", unsure("2027-01-08", "2027-01-10")], ["8.1.2027 - 10.1.2027", unsure("2027-01-08", "2027-01-10")],
    ["first weekend in May", "vague"], // starts on a Saturday
    ["Easter weekend", "vague"], ["the weekend after next", "vague"], ["a weekend in March", "vague"], ["next weekend", "vague"], ["the weekend after Easter", "vague"], ["weekend of the 15th", "vague"], ["every weekend in March", "vague"],
    ["long weekend in March", "vague"], ["last weekend", "vague"], ["weekend after 8 January", "vague"], ["new year weekend", "vague"],
    ["in March", "vague"], ["mid January", "vague"], ["end of January", "vague"], ["next week", "vague"], ["first week of March", "vague"], ["3 nights in March", "vague"], ["the first of March", "vague"], ["Christmas", "vague"],
    ["next Friday", "vague"], ["Friday next week", "vague"], ["Friday and Saturday", "vague"], ["day after tomorrow", "vague"], ["a week from Friday", "vague"], ["in 2 weeks", "vague"], ["in 3 days for 2 nights", "vague"],
    ["Friday 9 January", "vague"], ["Friday the 8th to Sunday", "vague"], ["8, 9 and 10 January", "vague"], ["between 8 and 10 January", "vague"], ["8 January or 15 January", "vague"], ["8 to 10 January or 15 to 17 January", "vague"],
    ["around 8 January", "vague"], ["before 10 January", "vague"], ["until 10 January", "vague"], ["leaving 10 January", "vague"], ["8 to 10 January for 3 nights", "vague"], ["8 January next year", "vague"], ["01/13/2027", "vague"],
    ["We want to stay 8 to 10 January but not the 9th", "vague"],
    ["Fri 8 to Sun 10 January", range("2027-01-08", "2027-01-10")], ["arriving 8 January and leaving 10 January", range("2027-01-08", "2027-01-10")], ["8 January at 5pm", range("2027-01-08")], ["looking at 15 to 17 January", range("2027-01-15", "2027-01-17")], ["at 15 January", range("2027-01-15")], ["8 January at 5", range("2027-01-08")],
    ["8-10 Jan, 2 adults", range("2027-01-08", "2027-01-10")], ["8 Jan 2 nights 2 adults please", range("2027-01-08", "2027-01-10")], ["Friday to Sunday", range("2027-01-01", "2027-01-03")],
    ["from tomorrow for 2 nights", range("2027-01-01", "2027-01-03")], ["13/01/2027 to 15/01/2027", range("2027-01-13", "2027-01-15")],
  ])("%s", (text, expected) => expect(readDates(text, THURSDAY)).toEqual(expected));

  it("clear only when every word is about a booking", () => {
    for (const text of ["Is 8 to 10 January free?", "How much is it for 8 to 10 January for 2?", "a room for a weekend in March?"]) expect(readStay(text, THURSDAY).clear, text).toBe(true);
    for (const text of ["is there wifi today?", "what time is breakfast on Sunday?", "is breakfast included on Saturday?", "see you Friday!", "I will pay tomorrow", "ok I'll send it today", "my birthday is 8 January"]) expect(readStay(text, THURSDAY).clear, text).toBe(false);
  });
});

it("a name, never a question or a day", () => {
  for (const name of ["Will Smith", "May Ansah", "Sunday Oliseh", "Grace", "Nii Armah Tagoe", "Kwame", "April", "Blessing Nice", "Patience Best", "Wisdom Cash", "Lovely Boateng"]) expect(readName(name), name).toBe(name);
  expect([readName("I'm Ama Mensah"), readName("under Kofi Asante please")]).toEqual(["Ama Mensah", "Kofi Asante"]);
  for (const text of ["do you have wifi", "wifi", "swimming pool", "is there parking", "i'm late", "hold on", "not sure yet", "Friday", "in March", "Friday to Sunday", "next weekend", "brb", "too much", "sounds expensive", "free cancellation", "let me think", "what is the price", "lol ok", "very nice", "nice", "dunno", "how much", "what about breakfast", "my wife"]) expect(readName(text), text).toBeNull();
});

it("questions, and a message in parts", () => {
  for (const text of ["do you have wifi", "is there wifi today", "Hi, what time is breakfast", "I want to know if you have a pool"]) expect(isQuestion(text), text).toBe(true);
  for (const text of ["8 to 10 January", "Ama Mensah", "I will pay tomorrow", "2 adults"]) expect(isQuestion(text), text).toBe(false);
  expect(partsOf("We want 8 to 10 January. Is breakfast included?")).toEqual(["We want 8 to 10 January.", "Is breakfast included?"]);
  expect(partsOf("8 to 10 Jan. 2027, do you have wifi")).toEqual(["8 to 10 Jan. 2027", "do you have wifi"]);
  expect(partsOf("8. January for 2. Do you have wifi?")).toEqual(["8. January for 2.", "Do you have wifi?"]);
});

it.each([
  ["I will pay tomorrow", "link"], ["ok I'll send it today", "link"], ["I'll send you a photo", null], ["I will pay when I arrive", null], ["see you Friday!", "bye"], ["looking forward to it", "bye"],
  ["is there a fee to cancel?", null], ["cancel the breakfast", null], ["Can you cancel my booking please", "cancel"], ["can you change the sheets in our room", null], ["do you have other rooms?", null], ["change to 15 to 17 January", "change"],
  ["how much is breakfast?", null], ["book a table for dinner", null], ["I want to book a room with breakfast", "book"], ["photos of the menu", null],
])("intent, guessing less: %s", (text, intent) => expect(readIntent(text)).toBe(intent));

describe("a request for a person", () => {
  it.each([
    "I want a person", "I need a person", "can someone call me", "human", "agent", "staff", "manager", "Human please", "a person", "a real person", "Manager?", "I want to speak to a person", "I need a human being", "give me a human", "can I get an agent",
    "connect me to the manager", "put me through to reception", "customer care", "I'd like someone to help me", "please call me", "call me back please", "give me a call", "can I talk to Dan?", "let me talk to the owner", "is anyone there", "anybody there?",
    "I don't want a bot, I want a person", "not a bot please", "stop the bot", "I don't want to talk to a robot", "someone should call us", "could a member of staff or a manager help me", "I paid but I need a person", "2 people, and I want to talk to someone", "I'd prefer a human", "need an agent", "is there somebody I can talk to",
  ])("%s", (text) => {
    expect(wantsPerson(text)).toBe(true);
    expect(readIntent(text)).toBe("person");
  });
  it.each([
    "1 person", "one person", "2 people", "just me", "for 1 person", "we are 3 people", "I want a room for 1 person", "I need a room for a person", "I want to book for one person", "I need to talk to my wife first", "I don't need a person", "Ama Mensah", "Grace Manager", "book", "yes",
    "8 to 10 January for 2 people", "I want the entire house", "I'd like to pay", "talk to you later", "price per person", "I want to book a room", "can we come with 4 people",
  ])("not: %s", (text) => expect(wantsPerson(text)).toBe(false));
  it("a person is no guest count", () => {
    expect(["a person", "I want a person", "a room for a person", "1 person", "one person", "one adult"].map((text) => readGuests(text, true))).toEqual([null, null, null, 1, 1, 1]);
  });
});

it("a question is understood only when nothing else is in it", () => {
  for (const [text, intent] of [["can I pay?", "link"], ["how do I pay?", "link"], ["can you send the link again?", "link"], ["can I book a room?", "book"], ["can I change my dates?", "change"], ["can I cancel my booking?", "cancel"], ["what is the price?", "price"], ["how much is it per night?", "price"], ["can I see photos of the house?", "rooms"]] as const)
    expect(readIntent(text), text).toBe(intent);
  for (const text of [
    "can I pay at the property?", "can I pay at the hotel?", "can I pay on check-in?", "can I pay on arrival?", "can I pay in cash?", "can I pay in two parts?", "can I book with my dog?", "can I book a room with a balcony?", "can I book on arrival?", "can I change my booking for free?", "can I change the dates on arrival?",
    "can I cancel on arrival?", "will you cancel my booking?", "is the price per person?", "yes?", "confirmed?", "menu?", "do you have photos of the pool?", "who do I pay", "would you cancel it for a storm",
  ]) expect(readIntent(text), text).toBeNull();
});

it("questions by how they start, and a date in May", () => {
  for (const text of ["who will meet us", "why is it so far", "may we bring a cake", "will it rain", "Thanks, is parking included", "have you got a fridge", "isn't there a fan", "Ama, what time is lunch", "8 to 10 January. does it have a fan", "do u allow smoking", "u have parking", "pls do u have wifi", "dont you have a pool", "wat time is lunch", "will it rain", "Will dogs bother you", "Will Smith?", "good day is one night possible", "my friend is one night possible", "ei massa can it be 4", "4 people can stay", "one night is it possible", "Good Day Is One Night Possible"]) expect(isQuestion(text), text).toBe(true);
  for (const text of ["May 5 to 7", "May", "may or june", "any is fine", "thanks, 2 people", "Will Smith", "May Ansah", "y", "pls book 8 to 10 January", "we are 4", "guests are 2", "2 people will stay", "2 adults are coming", "my wife and I will come", "3 will stay", "there will be 3 of us", "there are 4 of us", "2 is fine", "3 nights is ok", "the entire house would be great", "my name is Ama", "arrival is 8 January", "8 to 10 May we are 4",
    "payment has been made", "I have paid", "we can come 8 to 10 January", "let's do 3 nights", "I will pay as soon as possible", "Ama Will Mensah", "good morning we want 2 rooms", "it will be 2 nights", "I don't have momo", "we also have 2 kids", "we are checking in 8 January", "please check in 8 January", "I want to check out 10 January"]) expect(isQuestion(text), text).toBe(false);
  for (const text of ["any balcony", "will dogs bother you", "may pets swim"]) expect(readName(text), text).toBeNull();
  for (const text of ["Will Smith", "will smith", "May Ansah Boateng"]) expect(readName(text), text).toBe(text);
});
