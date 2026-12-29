import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vitest";
import { refresh, RefreshRefused } from "./Codex.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const failure = () => Effect.runPromise(Effect.flip(refresh("old")));

it.each([
  [400, true],
  [401, true],
  [403, false],
  [429, false],
  [503, false],
])("asks for a new sign-in only when the token is refused: %i", async (status, refused) => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status })));

  expect((await failure()) instanceof RefreshRefused).toBe(refused);
});

it("a fault of the network is no refusal", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("network")));

  expect(await failure()).not.toBeInstanceOf(RefreshRefused);
});

it("gives up on a server that never answers", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());

  vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
    init.signal?.aborted === true
      ? Promise.reject(new DOMException("late", "TimeoutError"))
      : new Promise(() => {}),
  );

  expect(await failure()).not.toBeInstanceOf(RefreshRefused);
  timeout.mockRestore();
});
