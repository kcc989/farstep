import { Entry } from "@farstep/contract/Thread";
import { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as SessionPoints from "./SessionPoints.ts";

const point = (at: string): SessionPoints.Point => ({
  key: "cred|model",
  sessionId: "s",
  at,
  holder: null,
});

const user = Entry.cases.User.make({ id: "", at: 0, text: "Do it." });
const answer = Entry.cases.Assistant.make({ id: "", at: 0, text: "Done." });
const notice = Entry.cases.Notice.make({ id: "", at: 0, text: "Pushed." });

const runtime = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  Effect.runSync(effect.pipe(Effect.provideService(RuntimeContext, runtime)));

/** A thread with these entries, whose turns started after the entries in `turns`. */
const thread = (
  entries: ReadonlyArray<Entry>,
  turns: ReadonlyArray<readonly [number, SessionPoints.Point | null]>,
  undelivered = false,
) => {
  const stored = new Map<string, string>();

  const points = SessionPoints.make({
    kv: {
      put: (schema, key, value) =>
        Effect.sync(
          () => void stored.set(key, Schema.encodeSync(Schema.fromJsonString(schema))(value)),
        ),
      list: (schema, prefix, options) =>
        Effect.sync(() =>
          [...stored.keys()]
            .filter((key) => key.startsWith(prefix) && key >= (options?.start ?? ""))
            .toSorted()
            .slice(0, options?.limit)
            .map(
              (key) =>
                [
                  key,
                  Schema.decodeSync(Schema.fromJsonString(schema))(stored.get(key) ?? ""),
                ] as const,
            ),
        ),
      remove: (key) => Effect.sync(() => void stored.delete(key)),
    },
    entries: (after, upTo) => Effect.succeed(entries.slice(after, upTo)),
  });

  for (const [seq, at] of turns) run(points.put(seq, at));

  const now = { seq: entries.length, point: point("now"), undelivered };

  return {
    before: (seq: number) => run(points.before(seq, now))?.at ?? null,
    dropFrom: (seq: number) => run(points.dropFrom(seq)),
  };
};

const two = [user, answer, notice, user, answer];

it("knows where the session stood before each message, and after the last one", () => {
  const { before } = thread(two, [
    [1, null],
    [4, point("first")],
  ]);

  // The first message: nothing was said before it.
  expect(before(1)).toBeNull();
  expect(before(4)).toBe("first");
  // A fork after the first answer, and one of the whole thread.
  expect(before(3)).toBe("first");
  expect(before(6)).toBe("now");
});

it("knows no point in the middle of a turn", () => {
  const joined = [user, answer, user, answer, user, user];
  const turns = [[1, null]] as const;

  // The session has the message that joined, so no point is from before it.
  expect(thread(joined.slice(0, 4), turns).before(3)).toBeNull();
  expect(thread(joined.slice(0, 3), turns).before(3)).toBeNull();
  expect(thread([user, answer, user, user], [...turns, [4, point("later")]]).before(3)).toBeNull();
  // A turn from before this record: the next point has its answer in it.
  expect(thread(two, [[4, point("first")]]).before(1)).toBeNull();
});

it("takes the session as it is for a message that the agent does not have", () => {
  const sent = [user, answer, user];

  expect(thread(sent, [[1, null]], true).before(3)).toBe("now");
  expect(thread(sent, [[1, null]], false).before(3)).toBeNull();
});

it("forgets the turns that a rewind took back", () => {
  const { before, dropFrom } = thread(two.slice(0, 3), [
    [1, null],
    [4, point("first")],
  ]);

  dropFrom(4);
  expect(before(4)).toBe("now");
});
