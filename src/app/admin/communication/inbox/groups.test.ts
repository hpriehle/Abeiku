import { expect, it } from "vitest";
import type { ConversationListItem } from "@/lib/db";
import type { InboxPeople } from "@/lib/guest-requests/chats";
import { groupChats } from "./groups";

const chat = (id: string, hour: number, guest_name = id) =>
  ({ id, phone: `2332400000${id}`, guest_name, guest_state: "lead", last_message_at: `2027-01-08T${String(hour).padStart(2, "0")}:00:00Z` }) as ConversationListItem;
const info = (list: "now" | "booked" | null, needsPerson = false) => ({ list, needsPerson }) as InboxPeople["chats"][string];
const none = { search: "", state: "" };

const people = {
  chats: { "1": info("now"), "2": info("now", true), "3": info("booked"), "4": info(null, true) },
  pinned: [chat("1", 9), chat("2", 1), chat("3", 2), chat("4", 3)],
} as unknown as InboxPeople;
const shape = (groups: ReturnType<typeof groupChats>) => groups.map((g) => [g.label, g.chats.map((c) => c.id).join("")]);

it("staying, booked, the rest; whoever needs a person first; nobody twice", () => {
  expect(shape(groupChats([chat("5", 12), chat("1", 9)], people, none))).toEqual([["Staying now", "21"], ["Booked", "3"], ["Everyone else", "45"]]);
});
it("without the people view, or nobody booked: the plain list", () => {
  expect(shape(groupChats([chat("5", 1), chat("6", 2)], null, none))).toEqual([[null, "65"]]);
});
it("search also filters the pinned chats", () => {
  expect(shape(groupChats([], people, { search: "00003", state: "" }))).toEqual([["Booked", "3"]]);
  expect(groupChats([], people, { search: "", state: "current_guest" })).toEqual([]);
});
