import { Entry, ThreadEvent } from "@farstep/contract/Thread";
import { expect, test } from "vitest";
import { applyLive, emptyLive, applyEvent } from "./Feeds.ts";

const delta = (text: string, offset: number) =>
  ThreadEvent.cases.Delta.make({ entryId: "3", text, offset });

const said = (id: string, text: string) => Entry.cases.Assistant.make({ id, at: 1, text });

const stored = (id: string, text: string) =>
  ThreadEvent.cases.Appended.make({ entry: said(id, text) });

test("partial text shows as one entry, and the stored entry replaces it", () => {
  const writing = [delta("Hel", 0), delta("lo", 3), delta("Hello", 0)].reduce(applyLive, emptyLive);

  expect(writing.draft?.text).toBe("Hello");

  const done = applyLive(writing, stored("3", "Hello."));

  expect(done.draft).toBeNull();
  expect(done.view.entries).toHaveLength(1);
  // A repeat after the entry is stored shows nothing.
  expect(applyLive(done, delta("Hello", 0)).draft).toBeNull();
});

test("a replay fills in the kept messages and adds the new ones", () => {
  const kept = { summary: null, entries: [said("1", "One"), said("2", "Tw")], live: null };
  const replay = [stored("1", "One"), stored("2", "Two"), stored("3", "Three")];
  const view = replay.reduce(applyEvent, kept);

  expect(view.entries).toEqual([said("1", "One"), said("2", "Two"), said("3", "Three")]);
  // The same again is no news, so nothing is drawn or kept again.
  expect(replay.reduce(applyEvent, view)).toBe(view);
});
