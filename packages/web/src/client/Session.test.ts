import { expect, test } from "vitest";
import { connectPathOf } from "./Session.ts";

const saved = (path: string) => JSON.stringify({ path, at: 1000 });

test("a sign-in goes back only to the app's connect page, while the app waits", () => {
  expect(connectPathOf(saved("/connect?port=5000&state=ab"), 2000)).toBe(
    "/connect?port=5000&state=ab",
  );
  expect(connectPathOf(saved("/connect?port=5000&state=ab"), 1000 + 10 * 60_000)).toBeNull();
  expect(connectPathOf(saved("//evil.example/connect?"), 2000)).toBeNull();
  expect(connectPathOf("not json", 2000)).toBeNull();
  expect(connectPathOf(null, 2000)).toBeNull();
});
