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
    ["Breakfast at 8 and my wife can't eat pork", { breakfast: "08:00", diet: "my wife can't eat pork" }],
    ["2 of us are vegetarian", { diet: "2 of us are vegetarian" }],
    ["8 of us are vegan", { diet: "8 of us are vegan" }],
    // They want no breakfast: not a diet, and no time to ask for.
    ["No breakfast please", { person: true }],
    ["no breakfast", { person: true }],
    ["No breakfast for us, thanks", { person: true }],
    ["I don't eat breakfast", { person: true }],
    ["We don't want breakfast", { person: true }],
    ["We'll skip breakfast", { person: true }],
    ["No thank you", { person: true }],
    ["No need", { person: true }],
    ["I don't eat in the morning", { person: true }],
    ["Do you have breakfast at 6?", { person: true }],
    ["We don't eat before 9am", { person: true }],
    ["No nuts at breakfast", { diet: "no nuts" }],
    ["No allergies, breakfast at 8", { breakfast: "08:00", diet: "" }],
    // Greetings and thanks never sink the answer.
    ["Good evening, 8am please", { breakfast: "08:00" }],
    ["Good evening. 8am", { breakfast: "08:00" }],
    ["Good morning, 8am", { breakfast: "08:00" }],
    ["Evening! 8am", { breakfast: "08:00" }],
    ["8am please, good night", { breakfast: "08:00" }],
    ["8am please, goodnight", { breakfast: "08:00" }],
    ["8am thank you very much", { breakfast: "08:00" }],
    ["8am please sir", { breakfast: "08:00" }],
    ["8am please madam", { breakfast: "08:00" }],
    ["Hi Dan, 8am would be lovely", { breakfast: "08:00" }],
    ["Tomorrow 8", { breakfast: "08:00", day: "tomorrow" }],
    ["8 tomorrow", { breakfast: "08:00", day: "tomorrow" }],
    ["9am, no we don't have any", { breakfast: "09:00", diet: "" }],
    ["7:30, and no we don't have any allergies", { breakfast: "07:30", diet: "" }],
    ["8am, no we eat everything", { breakfast: "08:00", diet: "" }],
    ["Let's do 9", { breakfast: "09:00" }],
    ["8:00 hrs", { breakfast: "08:00" }],
    ["0800", { breakfast: "08:00" }],
    ["08h00", { breakfast: "08:00" }],
    ["half 8", { breakfast: "08:30" }],
    ["8ish", { breakfast: "08:00" }],
    // Two negatives: no diet at all.
    ["There's nothing we can't eat, 8 please", { breakfast: "08:00", diet: "" }],
    ["8am, nothing I don't eat", { breakfast: "08:00", diet: "" }],
    ["8am. Nothing we can't eat", { breakfast: "08:00", diet: "" }],
    ["There isn’t anything that we cannot eat", { diet: "" }],
    ["No, we can eat everything", { diet: "" }],
    ["9am please, my son can't have eggs", { breakfast: "09:00", diet: "my son can't have eggs" }],
    ["8am. No shellfish for my wife", { breakfast: "08:00", diet: "no shellfish for my wife" }],
    ["8, no milk in anything please", { breakfast: "08:00", diet: "no milk in anything" }],
    ["My daughter doesn't like mushrooms", { diet: "my daughter doesn't like mushrooms" }],
    ["I'm allergic to nuts", { diet: "allergic to nuts" }],
    ["no pork please", { diet: "no pork" }],
    ["We don't eat pork", { diet: "don't eat pork" }],
    // About food, but not clear: a person reads it, the time is kept.
    ["8am, nothing we can't eat except pork", { breakfast: "08:00", person: true }],
    ["8am. Nothing we can't eat, only pork", { breakfast: "08:00", person: true }],
    ["No, only pork", { person: true }],
    ["8am, my son can't have kiwi", { breakfast: "08:00", person: true }],
    ["My son, who can't have eggs, would like 8am", { person: true }],
    ["We can't have breakfast at 8", { person: true }],
    [`${"We had a long drive. ".repeat(15)}I am allergic to nuts`, { person: true }],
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
    ["5pm thank you so much", { arrival: "5 PM" }],
    ["Around 5pm, good afternoon", { arrival: "5 PM" }],
    ["Evening, around 7", { arrival: "7 PM" }],
    ["Good morning, around 5", { arrival: "5 PM" }],
    ["Morning, around 5", { arrival: "5 PM" }],
    ["In the morning, around 6", null],
    ["By 4pm God willing", { arrival: "4 PM" }],
    ["1700", { arrival: "5 PM" }],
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
    ["Yes, thank you very much. Good night", { daily: true }],
    ["No we don't have any", { diet: "" }],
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
