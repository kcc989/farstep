import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const kept = new Map<string, string>();

beforeEach(() => {
  kept.clear();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The module as a page that was just loaded has it. */
const load = () => {
  vi.resetModules();

  return import("./SendOnce.ts");
};

it("sends the same thing with the same id until the server has it", async () => {
  const ids: Array<string> = [];

  const send = async (what: string, answers: boolean) => {
    const { sendOnce } = await load();

    await Effect.runPromise(
      sendOnce(what, (id) => {
        ids.push(id);

        return answers ? Effect.void : Effect.fail("lost");
      }).pipe(Effect.ignore),
    );
  };

  await send("a", false);
  await send("b", false);
  await send("a", true);
  await send("a", true);

  const [first, other, again, later] = ids;

  expect(again).toBe(first);
  expect(other).not.toBe(first);
  // The person can say the same words again.
  expect(later).not.toBe(first);
});
