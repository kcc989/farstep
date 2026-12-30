import { Entry, ThreadEvent } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { expect, test } from "vitest";
import {
  applyLive,
  emptyLive,
  applyEvent,
  type LiveView,
  SILENT_AFTER_MS,
  whileAlive,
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

test("a replay fills in the kept messages and adds the new ones", () => {
  const kept = {
    summary: null,
    entries: [said("1", "One"), said("2", "Tw")],
    live: null,
    settled: false,
  };

  const replay = [stored("1", "One"), stored("2", "Two"), stored("3", "Three")];
  const view = replay.reduce(applyEvent, kept);

  expect(view.entries).toEqual([said("1", "One"), said("2", "Two"), said("3", "Three")]);
  // The same again is no news, so nothing is drawn or kept again.
  expect(replay.reduce(applyEvent, view)).toBe(view);

  // An answered question looks open until the replay is over, so the view says when that is.
  const { Beat } = ThreadEvent.cases;
  const started = applyEvent(view, Beat.make({ replay: "started" }));

  expect(started.settled).toBe(false);
  expect(applyEvent(started, Beat.make({ replay: "ended" })).settled).toBe(true);
});

const ids = (live: LiveView) => live.view.entries.map(({ id }) => id);

test("a replay takes out what a rewind took back while this device was offline", () => {
  const { Beat, Rewound } = ThreadEvent.cases;
  // Rewound at 3 before, so 3 and 4 are gone. Then rewound at 6 with no news of it.
  const kept = ["1", "2", "5", "6", "7"].map((id) => stored(id, id)).reduce(applyLive, emptyLive);

  let last = kept;

  for (const event of [
    Beat.make({ replay: "started" }),
    Rewound.make({ from: "3" }),
    ...["1", "2", "5", "8", "9"].map((id) => stored(id, id)),
    Beat.make({ replay: "ended" }),
  ]) {
    last = applyLive(last, event);
    // What still stands is on the page all the time.
    expect(ids(last)).toEqual(expect.arrayContaining(["1", "2", "5"]));
  }

  expect(ids(last)).toEqual(["1", "2", "5", "8", "9"]);
  // A rewind while the page is open takes effect at once.
  expect(ids(applyLive(last, Rewound.make({ from: "8" })))).toEqual(["1", "2", "5"]);

  // With nothing after it, the end of the replay says what is gone.
  const short = [
    Beat.make({ replay: "started" }),
    Rewound.make({ from: "3" }),
    stored("1", "1"),
    stored("2", "2"),
    Beat.make({ replay: "ended" }),
  ].reduce(applyLive, kept);

  expect(ids(short)).toEqual(["1", "2"]);
});

/** Whether the feed is over after a long time with no event. */
const ends = (...first: ReadonlyArray<ThreadEvent>) =>
  Effect.gen(function* () {
    const seen: Array<ThreadEvent> = [];

    const fiber = yield* Stream.fromIterable(first).pipe(
      Stream.concat(Stream.never),
      whileAlive,
      Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
      Effect.exit,
      Effect.forkChild,
    );

    yield* TestClock.adjust(SILENT_AFTER_MS * 2);

    const exit = fiber.pollUnsafe();

    yield* Fiber.interrupt(fiber);

    return { over: exit !== undefined && Exit.isSuccess(exit), seen: seen.length };
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

test("a connection that goes silent fails, but not one of a server that sends no beats", async () => {
  expect(await ends()).toEqual({ over: true, seen: 0 });
  expect(await ends(ThreadEvent.cases.Beat.make({}), stored("1", "One"))).toEqual({
    over: true,
    seen: 2,
  });
  // An older server gets a beat ahead, which settles the view.
  expect(await ends(stored("1", "One"))).toEqual({ over: false, seen: 2 });
});
