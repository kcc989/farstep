import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, totals } from "../report.js";

test("adds up each category", () => {
  const expenses = parse("date,category,amount\n2026-05-02,food,12.50\n2026-05-21,food,30.00\n");

  assert.deepEqual(totals(expenses), [["food", 4250]]);
});
