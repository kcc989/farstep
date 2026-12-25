import { expect, it } from "vitest";
import { keepAsset } from "./worker.ts";

it("answers 404 for a file of another version, and not with the app's page", () => {
  const missing = keepAsset(
    new Response("<!doctype html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
  );

  expect(missing.status).toBe(404);
  expect(missing.headers.get("cache-control")).toBe("no-store");
});
