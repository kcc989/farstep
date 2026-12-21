import { Entry, ThreadEvent } from "@farstep/contract/Thread";
import { expect, test } from "vitest";
import { applyLive, emptyLive, shownView } from "./Feeds.ts";

const delta = (text: string, offset: number) =>
  ThreadEvent.cases.Delta.make({ entryId: "3", text, offset });

const stored = (id: string, text: string) =>
  ThreadEvent.cases.Appended.make({ entry: Entry.cases.Assistant.make({ id, at: 1, text }) });

test("partial text shows as one entry, and the stored entry replaces it", () => {
  const writing = [delta("Hel", 0), delta("lo", 3), delta("Hello", 0)].reduce(applyLive, emptyLive);

  expect(shownView(writing).entries.map((entry) => entry.id)).toEqual(["3"]);
  expect(writing.draft?.text).toBe("Hello");

  const done = applyLive(writing, stored("3", "Hello."));

  expect(done.draft).toBeNull();
  expect(shownView(done).entries).toHaveLength(1);
  // A repeat after the entry is stored shows nothing.
  expect(applyLive(done, delta("Hello", 0)).draft).toBeNull();
});
