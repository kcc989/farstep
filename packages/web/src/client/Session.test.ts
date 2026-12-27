import { afterEach, expect, test, vi } from "vitest";
import { apiHeaders, connectPathOf, setAccessToken, setApiUrl, setToken } from "./Session.ts";

afterEach(() => vi.unstubAllGlobals());

const saved = (path: string) => JSON.stringify({ path, at: 1000 });

test("a sign-in goes back only to the app's connect page, while the app waits", () => {
  expect(connectPathOf(saved("/connect?port=5000&state=ab"), 2000)).toBe(
    "/connect?port=5000&state=ab",
  );
  expect(connectPathOf(saved("/connect?port=5000&state=ab"), 1000 + 10 * 60_000)).toBeNull();
  expect(connectPathOf(saved("/connect-agent?client_id=a"), 2000)).toBe(
    "/connect-agent?client_id=a",
  );
  expect(connectPathOf(saved("//evil.example/connect?"), 2000)).toBeNull();
  expect(connectPathOf("not json", 2000)).toBeNull();
  expect(connectPathOf(null, 2000)).toBeNull();
});

test("a saved sign-in goes only to its own server, and waits there for the way back", () => {
  const kept = new Map<string, string>();

  vi.stubGlobal("location", { href: "https://web.example/" });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });

  setApiUrl("https://one.example");
  setToken("owner-token");
  setAccessToken("service-id", "service-secret");

  const mine = apiHeaders();

  setApiUrl("https://one.example/api/");
  expect(apiHeaders()).toEqual(mine);

  setApiUrl("https://0ne.example");
  expect(apiHeaders()).toEqual({ authorization: "Bearer " });

  setApiUrl("https://one.example");
  expect(apiHeaders()).toEqual(mine);
});
