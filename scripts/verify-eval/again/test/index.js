import assert from "node:assert/strict";
import { test } from "node:test";
import { chunk, retry, slug } from "../index.js";

test("retry gives the first result", async () => {
  assert.equal(await retry(async () => "ok"), "ok");
});

test("slug joins words", () => {
  assert.equal(slug("Hello, world!"), "hello-world");
});

test("chunk cuts a list", () => {
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
});
