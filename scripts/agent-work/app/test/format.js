import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate, formatMoney } from "../public/format.js";

test("dates are short", () => {
  assert.equal(formatDate("2026-03-03"), "Mar 3");
});

test("money has two decimals", () => {
  assert.equal(formatMoney(123456), "$1,234.56");
});
