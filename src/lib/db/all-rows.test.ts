import { expect, it } from "vitest";
import { allRows } from "./all-rows";

it("reads past the 1000-row limit and throws on an error", async () => {
  const table = Array.from({ length: 2300 }, (_, i) => i);
  expect(await allRows<number>(async (a, b) => ({ data: table.slice(a, b + 1), error: null }))).toEqual(table);
  await expect(allRows(async () => ({ data: null, error: new Error("down") }))).rejects.toThrow("down");
});
