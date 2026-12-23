import assert from "node:assert/strict";
import { test } from "node:test";
import { balances, settle } from "../src/balances.js";

test("the payer is owed what the others share", () => {
  const totals = balances([{ cents: 3000, paidBy: "Ana", people: ["Ana", "Ben", "Cy"] }]);

  assert.deepEqual(totals, { Ana: 2000, Ben: -1000, Cy: -1000 });
});

test("payments bring the balances to zero", () => {
  assert.deepEqual(settle({ Ana: 2000, Ben: -1000, Cy: -1000 }), [
    { from: "Ben", to: "Ana", cents: 1000 },
    { from: "Cy", to: "Ana", cents: 1000 },
  ]);
});
