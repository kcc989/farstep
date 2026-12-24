import { expect, test } from "vitest";
import { firstRow } from "./Older.ts";

test("a chat opens with its newest rows, and the first one stays while new rows come", () => {
  expect(firstRow(45, 0)).toBe(0);
  expect(firstRow(400, 0)).toBe(360);
  // New rows at the foot do not take one away at the top each time.
  expect(firstRow(420, 0)).toBe(firstRow(391, 0));
  expect(firstRow(400, 1)).toBe(330);
  expect(firstRow(400, Infinity)).toBe(0);
});
