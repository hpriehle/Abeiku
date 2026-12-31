import { describe, expect, it } from "vitest";
import { orderText, parseOrder } from "./order";
import { parseGuestInfo } from "./guest-info";

const MENU = [
  { name: "Jollof rice", price: 80 },
  { name: "Rice and beans", price: 60 },
  { name: "Grilled fish", price: 120 },
  { name: "Pancakes", price: 45.5 },
];
const read = (s: string) => parseOrder(s, MENU)?.map((l) => `${l.count} ${l.name}`).join(", ") ?? null;

describe("parseOrder", () => {
  it.each([
    ["Can we have 2 jollof rice and one grilled fish please", "2 Jollof rice, 1 Grilled fish"],
    ["I'd like the jollof for dinner at 7pm", "1 Jollof rice"],
    ["2 pancakes", "2 Pancakes"],
    ["jollof x2 please", "2 Jollof rice"],
    ["2x fish, 1x rice and beans", "2 Grilled fish, 1 Rice and beans"],
    ["Please bring us two plates of rice and beans tonight around 7:30", "2 Rice and beans"],
    ["a pancake please", "1 Pancakes"],
  ])("%s", (text, want) => expect(read(text)).toBe(want));

  it.each([
    "no fish please", // dietary needs
    "I'm allergic to fish",
    "I can't have pancakes",
    "can I have rice", // two meals have rice
    "2 lobster please", // not on the list
    "2 jollof and 1 lobster", // never half an order
    "fish",
    "we like the jollof",
    "how much is the jollof?",
    "2 jollof for 4 people",
    "",
  ])("a person reads: %s", (text) => expect(read(text)).toBeNull());

  it("no meals set = never an order", () => expect(parseOrder("2 jollof please", [])).toBeNull());

  it("prices and total; no total while a price is missing", () => {
    expect(orderText(parseOrder("2 jollof and 1 pancake please", MENU)!, "GHS")).toBe("2 x Jollof rice (GHS 160), 1 x Pancakes (GHS 45.5), total GHS 205.5");
    expect(orderText([{ name: "Soup", count: 1, price: 0 }, { name: "Fish", count: 1, price: 9 }], "GHS")).toBe("1 x Soup, 1 x Fish (GHS 9)");
  });
});

describe("parseGuestInfo", () => {
  const ok = { wifi_name: "", wifi_password: " made-up ", breakfast_hours: "", house_notes: "", meals: [{ name: "Jollof rice", price: "80" }] };
  it("trims, and empty is null", () =>
    expect(parseGuestInfo(ok)).toEqual({ ok: true, info: { wifi_name: null, wifi_password: "made-up", breakfast_hours: null, house_notes: null, meals: [{ name: "Jollof rice", price: 80 }] } }));
  it.each([
    [null],
    [{ wifi_name: "x", meals: [] }], // a missing field must not clear the stored one
    [{ ...ok, meals: [{ name: "Soup", price: "" }] }],
    [{ ...ok, meals: [{ name: "Soup", price: "-1" }] }],
    [{ ...ok, meals: [{ name: "Soup", price: "9" }, { name: "soup", price: "8" }] }],
    [{ ...ok, house_notes: "x".repeat(1001) }],
  ])("refuses %j", (input) => expect(parseGuestInfo(input).ok).toBe(false));
});
