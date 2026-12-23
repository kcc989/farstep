import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";

const newStore = async () =>
  openStore(join(await mkdtemp(join(tmpdir(), "splitly-")), "data.json"));

test("an expense is found by its id", async () => {
  const store = await newStore();
  const lunch = await store.add({ title: "Lunch", cents: 1200, paidBy: "Ana", people: ["Ana"] });

  await store.add({ title: "Taxi", cents: 900, paidBy: "Ben", people: ["Ana", "Ben"] });

  assert.equal((await store.find(lunch.id)).title, "Lunch");
});
