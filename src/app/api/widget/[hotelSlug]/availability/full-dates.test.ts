import { describe, expect, it } from "vitest";
import { fullDates } from "./full-dates";

const suite = { id: "s", slug: "suite", room_type: "standard" as const, group_id: null, total_rooms: 3 };
const stay = (room_slug: string, rooms_count: number | null, check_in: string, check_out: string) => ({ room_slug, rooms_count, check_in, check_out });

describe("fullDates", () => {
  it("one booking of 3 rooms does not fill the date; three do, and the check-out day stays free", () => {
    const one = [stay("suite", 1, "2027-01-30", "2027-02-02")];
    expect(fullDates([suite], one)).toEqual([]);
    expect(fullDates([suite], [...one, stay("suite", 2, "2027-01-31", "2027-02-01")])).toEqual(["2027-01-31"]);
    expect(fullDates([suite], [stay("suite", 3, "2027-01-30", "2027-02-01")])).toEqual(["2027-01-30", "2027-01-31"]);
  });

  it("asking for more rooms than are left is full", () => {
    const stays = [stay("suite", null, "2027-01-01", "2027-01-02")];
    expect(fullDates([suite], stays, "suite", 2)).toEqual([]);
    expect(fullDates([suite], stays, "suite", 3)).toEqual(["2027-01-01"]);
  });

  it("a whole-property block fills every room", () => {
    const other = { ...suite, id: "o", slug: "other", total_rooms: 1 };
    const stays = [stay("main", 4, "2027-01-01", "2027-01-02")];
    expect(fullDates([suite, other], stays)).toEqual(["2027-01-01"]);
    expect(fullDates([suite, other], stays, "other")).toEqual(["2027-01-01"]);
  });

  it("the hotel is full only when every room type is", () => {
    const other = { ...suite, id: "o", slug: "other", total_rooms: 1 };
    const stays = [stay("other", 1, "2027-01-01", "2027-01-02")];
    expect(fullDates([suite, other], stays, "other")).toEqual(["2027-01-01"]);
    expect(fullDates([suite, other], stays)).toEqual([]);
  });

  it("a group and its rooms block each other", () => {
    const house = { id: "g", slug: "house", room_type: "group" as const, group_id: null, total_rooms: 1 };
    const a = { id: "a", slug: "a", room_type: "individual" as const, group_id: "g", total_rooms: 1 };
    const b = { ...a, id: "b", slug: "b" };
    const rooms = [house, a, b];
    const oneRoom = [stay("a", 1, "2027-01-01", "2027-01-02")];
    expect(fullDates(rooms, oneRoom, "house")).toEqual(["2027-01-01"]);
    expect(fullDates(rooms, oneRoom, "b")).toEqual([]);
    expect(fullDates(rooms, oneRoom)).toEqual([]);
    expect(fullDates(rooms, [stay("house", 1, "2027-01-01", "2027-01-02")])).toEqual(["2027-01-01"]);
  });
});
