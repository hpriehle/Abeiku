import { describe, expect, it } from "vitest";
import { parseStayText, type Asked, type Understood } from "./parse";

const cases = (asked: Asked, rows: [string, Understood | null][]) => {
  for (const [text, want] of rows) it(`${asked}: ${text}`, () => expect(parseStayText(text, asked)).toEqual(want));
};

describe("after the breakfast question", () => {
  cases("breakfast", [
    ["7 AM", { breakfast: "07:00" }],
    ["8", { breakfast: "08:00" }],
    ["8.30 please", { breakfast: "08:30" }],
    ["Around 8:30 a.m. tomorrow, thank you 😊", { breakfast: "08:30", day: "tomorrow" }],
    ["half past seven", { breakfast: "07:30" }],
    ["We would like breakfast at 9 o'clock", { breakfast: "09:00" }],
    ["8am, no nuts", { breakfast: "08:00", diet: "no nuts" }],
    ["8am and no eggs or milk please", { breakfast: "08:00", diet: "no eggs or milk" }],
    ["8 am. I'm allergic to peanuts, shellfish and eggs", { breakfast: "08:00", diet: "allergic to peanuts, shellfish and eggs" }],
    ["Breakfast at 8 and my wife can't eat pork", { breakfast: "08:00", diet: "wife can't eat pork" }],
    ["2 of us are vegetarian", { diet: "2 of us are vegetarian" }],
    ["8 of us are vegan", { diet: "8 of us are vegan" }],
    ["9am, no allergies", { breakfast: "09:00", diet: "" }],
    ["No", { diet: "" }],
    ["8am, nothing", { breakfast: "08:00", diet: "" }],
    ["8 AM. What's the wifi password?", { breakfast: "08:00", wifi: true }],
    ["Can we have dinner at 7?", { person: true }],
    ["Do you have vegan options?", { person: true }],
    // Not understood: a person reads it.
    ["Can we check out at 2pm?", null],
    ["Need a taxi at 9", null],
    ["8am, and a taxi at 10", null],
    ["8am for me and 9am for the kids", null],
    ["we are 4", null],
    ["breakfast for 8", null],
    ["no hot water in the room", null],
    ["8pm", null],
    ["Room 7", null],
    ["Thank you!", null],
    ["🙏", null],
  ]);
});

describe("after the arrival question", () => {
  cases("arrival", [
    ["5pm", { arrival: "5 PM" }],
    ["Around 5", { arrival: "5 PM" }],
    ["17:30", { arrival: "5:30 PM" }],
    ["We should get there between 4 and 5pm", { arrival: "4 PM to 5 PM" }],
    ["We are arriving at 9 in the evening", { arrival: "9 PM" }],
    ["noon", { arrival: "12 PM" }],
    ["around 10", null],
    ["in 5 hours", null],
    ["we are 4", null],
    ["Arriving at 5 and we need airport pickup", null],
    ["No", null],
  ]);
});

describe("after 'Same time every morning?'", () => {
  cases("daily", [
    ["Yes please", { daily: true }],
    ["same time every day", { daily: true }],
    ["no thanks", { daily: false }],
    ["9am", { breakfast: "09:00" }],
    ["Yes, 9am", null],
    ["No, 9 on Sunday", null],
  ]);
});

describe("with nothing asked", () => {
  cases(null, [
    ["Breakfast at 8 please", { breakfast: "08:00" }],
    ["We arrive at 6pm", { arrival: "6 PM" }],
    ["I am allergic to nuts", { diet: "allergic to nuts" }],
    ["wifi?", { wifi: true }],
    ["What is the Wi-Fi password", { wifi: true }],
    ["The wifi is not working", { person: true }],
    ["What time is breakfast?", { person: true }],
    ["What do you have for lunch?", { menu: true }],
    ["8am", null],
    ["yes", null],
    ["no", null],
    ["The breakfast was great", null],
    ["Is the pool open?", null],
  ]);
});
