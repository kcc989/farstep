import { Entry, ThreadEvent } from "@farstep/contract/Thread";
import { expect, test } from "vitest";
import {
  advance,
  applyLive,
  arrive,
  emptyLive,
  emptyPaced,
  isBehind,
  settle,
  shownView,
  applyEvent,
} from "./Feeds.ts";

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

const FRAME = 16;

/** Clumps of text every 300 ms, as a network read gives them, shown frame by frame. */
const play = (answer: string) => {
  let paced = emptyPaced;
  const lengths: Array<number> = [];

  for (let time = 0; time < 30_000 && (time === 0 || isBehind(paced)); time += FRAME) {
    const at = Math.floor(time / 300) * 60;

    if (Math.floor((time - FRAME) / 300) < Math.floor(time / 300)) {
      if (at < answer.length) paced = arrive(paced, delta(answer.slice(at, at + 60), at));
      else paced = arrive(paced, stored("3", answer));
    }

    paced = advance(paced, FRAME);

    const entry = shownView(paced).entries[0];

    lengths.push(entry !== undefined && Entry.guards.Assistant(entry) ? entry.text.length : 0);
  }

  return { paced, lengths };
};

test("clumps of text come out at an even pace, whole words, and to the end", () => {
  const answer = "The beam swung out into the rain and she watched it go. ".repeat(20).trim();
  const { paced, lengths } = play(answer);
  const steps = lengths.map((length, index) => length - (lengths[index - 1] ?? 0));

  expect(lengths.at(-1)).toBe(answer.length);
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  // A clump has 60 characters; no frame shows more than about a word or two of it.
  expect(Math.max(...steps)).toBeLessThan(20);
  expect(settle(paced).answer).toBeNull();
});

test("what follows an answer waits for its text, and a long answer joined late shows at once", () => {
  const tool = ThreadEvent.cases.Appended.make({
    entry: Entry.cases.Notice.make({ id: "4", at: 1, text: "Next" }),
  });

  const waiting = [delta("Hello there", 0), stored("3", "Hello there"), tool].reduce(
    arrive,
    emptyPaced,
  );

  expect(shownView(waiting).entries).toHaveLength(0);
  expect(shownView(advance(waiting, 1000)).entries).toHaveLength(2);

  const late = arrive(emptyPaced, delta("word ".repeat(200), 0));

  expect(isBehind(late)).toBe(false);
});

test("shows new reactions on an entry it has, and leaves the answer in progress alone", () => {
  const entry = Entry.cases.Assistant.make({ id: "1", at: 1, text: "Done." });
  const again = { ...entry, reactions: [{ emoji: "👍", by: "person" as const }] };
  const writing = ThreadEvent.cases.Delta.make({ entryId: "2", text: "Next", offset: 0 });

  const events = [entry, again].map((item) => ThreadEvent.cases.Appended.make({ entry: item }));

  const before = [events[0], writing].reduce(
    (live, e) => (e ? applyLive(live, e) : live),
    emptyLive,
  );

  const after = events[1] === undefined ? before : applyLive(before, events[1]);

  expect(after.view.entries).toEqual([again]);
  expect(after.draft?.text).toBe("Next");
});

test("a replay fills in the kept messages and adds the new ones", () => {
  const kept = { summary: null, entries: [said("1", "One"), said("2", "Tw")], live: null };
  const replay = [stored("1", "One"), stored("2", "Two"), stored("3", "Three")];
  const view = replay.reduce(applyEvent, kept);

  expect(view.entries).toEqual([said("1", "One"), said("2", "Two"), said("3", "Three")]);
  // The same again is no news, so nothing is drawn or kept again.
  expect(replay.reduce(applyEvent, view)).toBe(view);
});
