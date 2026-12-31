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
    ["8am and no eggs or milk please", { breakfast: "08:00", diet: "no eggs or milk please" }],
    ["8 am. I'm allergic to peanuts, shellfish and eggs", { breakfast: "08:00", diet: "I'm allergic to peanuts, shellfish and eggs" }],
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
    ["No nuts at breakfast", { diet: "No nuts at breakfast" }],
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
    ["8am. No shellfish for my wife", { breakfast: "08:00", diet: "No shellfish for my wife" }],
    ["8, no milk in anything please", { breakfast: "08:00", diet: "no milk in anything please" }],
    ["My daughter doesn't like mushrooms", { diet: "My daughter doesn't like mushrooms" }],
    ["I'm allergic to nuts", { diet: "I'm allergic to nuts" }],
    ["no pork please", { diet: "no pork please" }],
    ["We don't eat pork", { diet: "We don't eat pork" }],
    // About food, but not clear: a person reads it, the time and their words are kept.
    ["8am, nothing we can't eat except pork", { breakfast: "08:00", diet: "nothing we can't eat except pork", person: true }],
    ["8am. Nothing we can't eat, only pork", { breakfast: "08:00", diet: "Nothing we can't eat, only pork", person: true }],
    ["No, only pork", { diet: "No, only pork", person: true }],
    ["8am, my son can't have kiwi", { breakfast: "08:00", diet: "my son can't have kiwi", person: true }],
    ["My son, who can't have eggs, would like 8am", { diet: "My son, who can't have eggs, would like 8am", person: true }],
    ["We can't have breakfast at 8", { person: true }],
    [`${"We had a long drive. ".repeat(15)}I am allergic to nuts`, { diet: `${"We had a long drive. ".repeat(15)}I am allergic to nuts`, person: true }],
    ["9am, no allergies", { breakfast: "09:00", diet: "" }],
    ["No", { diet: "" }],
    ["8am, nothing", { breakfast: "08:00", diet: "" }],
    ["8 AM. What's the wifi password?", { breakfast: "08:00", wifi: true }],
    ["Can we have dinner at 7?", { person: true }],
    ["Do you have vegan options?", { diet: "Do you have vegan options?", person: true }],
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
    ["Yes, 9am every day", { breakfast: "09:00", daily: true }],
    ["No, 8am every day", { breakfast: "08:00", daily: true }],
    ["No, 9 on Sunday", null],
  ]);
});

describe("with nothing asked", () => {
  cases(null, [
    ["Breakfast at 8 please", { breakfast: "08:00" }],
    ["We arrive at 6pm", { arrival: "6 PM" }],
    ["I am allergic to nuts", { diet: "I am allergic to nuts" }],
    ["Not vegetarian", { diet: "" }],
    ["Everything is great", null],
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

describe("no restrictions, said in many ways", () => {
  cases("breakfast", [
    ...[
      "no", "none", "Nothing", "None at all", "we have no allergies or anything", "we don't have allergies", "We don’t have allergies", "I'm not allergic to anything", "Not vegetarian",
      "No restrictions for us", "None of us are vegetarian", "No one is allergic to anything", "We eat everything", "We are fine with anything", "No special diet",
      "No dietary requirements that we know of", "Not that I'm aware of", "I don't have any food allergies or restrictions", "We are neither vegetarian nor vegan",
      "No, we are not vegetarians", "We have none", "I don't think so", "We haven't got any allergies", "No thank you, we have no allergies", "We're not picky", "No allergies, no restrictions",
    ].map((text): [string, Understood] => [text, { diet: "" }]),
    ["8am and no allergies at all", { breakfast: "08:00", diet: "" }],
    ["9 is good and we have no allergies", { breakfast: "09:00", diet: "" }],
    ["We don't have allergies so 9 is fine", { breakfast: "09:00", diet: "" }],
  ]);
});

describe("only the time goes, the guest's words stay", () => {
  cases("breakfast", [
    ["We are vegan so 9am", { breakfast: "09:00", diet: "We are vegan" }],
    ["We are vegan so 9", { breakfast: "09:00", diet: "We are vegan" }],
    ["I am vegetarian and 9 is good", { breakfast: "09:00", diet: "I am vegetarian" }],
    ["9 is good and I am vegetarian", { breakfast: "09:00", diet: "I am vegetarian" }],
    ["8am we are vegan", { breakfast: "08:00", diet: "we are vegan" }],
    ["8a.m. no nuts", { breakfast: "08:00", diet: "no nuts" }],
    ["We are vegan at half past eight", { breakfast: "08:30", diet: "We are vegan" }],
    ["We'd like breakfast at 8 and don't eat pork", { breakfast: "08:00", diet: "don't eat pork" }],
    ["We want a vegetarian breakfast at 8", { breakfast: "08:00", diet: "We want a vegetarian breakfast" }],
    ["I'm allergic to nuts breakfast at 8", { breakfast: "08:00", diet: "I'm allergic to nuts" }],
    ["I'm allergic to nuts I'd like 8am", { breakfast: "08:00", diet: "I'm allergic to nuts" }],
    ["no pork for him and for me at 8", { breakfast: "08:00", diet: "no pork for him and for me" }],
    ["8am me and my wife are vegan", { breakfast: "08:00", diet: "me and my wife are vegan" }],
    ["I can't eat dairy (cheese is OK) 8am", { breakfast: "08:00", diet: "I can't eat dairy (cheese is OK)" }],
    ["Hi Dan, my wife is vegan. 9am. Thanks!", { breakfast: "09:00", diet: "my wife is vegan" }],
    ["no nuts, 8am, no milk", { breakfast: "08:00", diet: "no nuts, no milk" }],
    ["Vegetarian but eggs are fine, 8:30", { breakfast: "08:30", diet: "Vegetarian but eggs are fine" }],
    // The time can't be cut off cleanly, or a "no" with more to it: every word stays, and a person reads it.
    ["I'm vegan so 8am and no nuts", { breakfast: "08:00", diet: "I'm vegan so 8am and no nuts", person: true }],
    ["vegan breakfast at 8 for two", { breakfast: "08:00", diet: "vegan breakfast at 8 for two", person: true }],
    ["allergic to shellfish at 8 or 9", { diet: "allergic to shellfish at 8 or 9", person: true }],
    ["I'm not allergic to anything but nuts", { diet: "I'm not allergic to anything but nuts", person: true }],
    ["I'm not vegetarian but I don't eat pork", { diet: "I'm not vegetarian but I don't eat pork", person: true }],
    ["No allergies except shellfish", { diet: "No allergies except shellfish", person: true }],
    ["No allergies, but my wife is vegan", { diet: "No allergies, but my wife is vegan", person: true }],
    ["No allergies, eggs make me sick", { diet: "No allergies, eggs make me sick", person: true }],
    ["I'm allergic to nuts, kiwi, 8am", { breakfast: "08:00", diet: "I'm allergic to nuts, kiwi", person: true }],
    ["I'm allergic to nuts and the shower is broken", { diet: "I'm allergic to nuts and the shower is broken", person: true }],
    ["I had a bad reaction to nuts, 8am", { breakfast: "08:00", diet: "I had a bad reaction to nuts", person: true }],
    ["Can you do gluten free? I'm coeliac", { diet: "Can you do gluten free? I'm coeliac", person: true }],
    // About food or the stay, but no dietary need: never recorded.
    ["The eggs weren't nice", { person: true }],
    ["The vegan breakfast was great", { person: true }],
    ["We can't have a shower", { person: true }],
    ["Do you have vegan food", { diet: "Do you have vegan food", person: true }],
    ["Everything is perfect, thank you", null],
  ]);
});

describe("after a later evening's question, which asks for a time only", () => {
  cases("morning", [
    ["9", { breakfast: "09:00" }],
    ["No", { person: true }],
    ["none", { person: true }],
    ["no breakfast", { person: true }],
    ["7:30, no nuts either", { breakfast: "07:30", diet: "no nuts either" }],
    ["vegan please, 9", { breakfast: "09:00", diet: "vegan please" }],
    ["no allergies, 8", { breakfast: "08:00", diet: "" }],
  ]);
});

describe("anything else said to 'is there anything you can't eat?' is kept word for word, for a person", () => {
  const kept = (rows: [string, string, string?][]): [string, Understood][] =>
    rows.map(([text, diet, breakfast]) => [text, { ...(breakfast && { breakfast }), diet, person: true }]);
  cases("breakfast", [
    ...kept([
      ["8am, no kiwi", "no kiwi", "08:00"],
      ["8 no kiwi", "no kiwi", "08:00"],
      ["8am for two, no kiwi", "no kiwi", "08:00"],
      ["no kiwi at 8", "no kiwi", "08:00"],
      ["Okra makes my throat itch, 7:30", "Okra makes my throat itch", "07:30"],
      ...[
        "No kiwi please", "veg only", "veggie please", "no okra", "nothing except kiwi", "I can't have kiwi", "none of us eat meat", "My wife is pregnant so no raw fish",
        "my blood pressure means low salt", "no allergies, just no sushi", "nothing with nuts", "we don't have allergies, but no kiwi", "no allergies. kiwi though",
        "no restrictions, actually yes, kiwi", "all good except kiwi", "Yes, shellfish", "pas de porc", "kiwi",
      ].map((text): [string, string] => [text, text]),
    ]),
    ["what I can't eat is kiwi", { diet: "what I can't eat is kiwi" }],
    ["pescetarian", { diet: "pescetarian" }],
    ["Can you make it without kiwi?", { diet: "Can you make it without kiwi?", person: true }],
    ["8am thanks, and I'm lactose intolerant", { breakfast: "08:00", diet: "I'm lactose intolerant" }],
    ...["zero allergies", "we have zero restrictions", "no dietary issues", "no issues", "All good", "All good, thanks", "Anything is fine", "Nothing to worry about", "nil", "n/a", "absolutely none", "none that I can think of", "0 allergies", "We're good", "not at all", "No, everything's fine"].map(
      (text): [string, Understood] => [text, { diet: "" }],
    ),
    ["8am, all good", { breakfast: "08:00", diet: "" }],
    // Plainly about something else.
    ["The shower is broken", null],
    ["We are going to the beach", null],
    ["We had a lovely evening", null],
    ["Good evening Dan", null],
    ["Thanks for the lovely welcome", null],
    ["We are tired, going to sleep", null],
    ["as early as possible", null],
    ["8am for my boss", null],
    ["Ok, see you then", null],
  ]);
  cases("morning", kept([["9, no kiwi", "no kiwi", "09:00"]]));
});
