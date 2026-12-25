import { expect, it } from "vitest";
import { keepAsset } from "./worker.ts";

it("lets the browser keep a built file for good", async () => {
  const kept = keepAsset(
    new Response("code", {
      headers: { "content-type": "text/javascript", "cache-control": "public, max-age=0" },
    }),
  );

  expect(kept.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(await kept.text()).toBe("code");
});

it("answers 404 for a file of another version, and not with the app's page", () => {
  const missing = keepAsset(
    new Response("<!doctype html>", { headers: { "content-type": "text/html; charset=utf-8" } }),
  );

  expect(missing.status).toBe(404);
  expect(missing.headers.get("cache-control")).toBe("no-store");
});
