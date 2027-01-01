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

/** The module as a page that was just loaded has it: nothing in memory. */
const load = () => {
  vi.resetModules();

  return import("./PendingChat.ts");
};

it("gives the first message again after a reload, until the server has it", async () => {
  (await load()).holdChat("prj_1", { text: "Hello", files: [], choice: "c|m", effort: "high" });

  const again = await load();
  const held = again.takeChat("prj_1");

  expect(held).toMatchObject({ text: "Hello", files: [], choice: "c|m", effort: "high" });
  // The same id: the server takes it once, also when the first try did arrive.
  expect((await load()).takeChat("prj_1")?.requestId).toBe(held?.requestId);
  expect(again.takeChat("prj_2")).toBeNull();

  again.sentChat("prj_1");
  expect((await load()).takeChat("prj_1")).toBeNull();
});
