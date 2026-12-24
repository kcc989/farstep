import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Kv from "./Kv.ts";

/**
 * Where the agent's own conversation stood at the start of each turn. A rewind and a fork go on in a
 * copy of that conversation which ends there, so the agent keeps what it read and thought. When a
 * point is not known, or its conversation is gone, they start a new one with the text of the thread
 * (`Thread.carryOf`).
 */

/** The thread that has the conversation, when it is another one. */
export const Holder = Schema.Struct({ projectId: ProjectId, threadId: ThreadId });

export type Holder = typeof Holder.Type;

export const Point = Schema.Struct({
  /** The credential, the model and the generation of the conversation (`Thread.sessionKeyOf`). */
  key: Schema.String,
  /** Claude Code's session, or the number of the conversation in Pi. */
  sessionId: Schema.String,
  /** Its last message: the uuid in Claude Code, or the number of the entry in Pi. */
  at: Schema.String,
  holder: Schema.NullOr(Holder),
});

export type Point = typeof Point.Type;

/** A turn that starts with no known point says so: a later point has its message in it. */
const Stored = Schema.NullOr(Point);

const POINTS = "point:";

const keyOf = (seq: number) => `${POINTS}${String(seq).padStart(10, "0")}`;

/** Whether the agent worked in these entries. */
export const worked = (entries: ReadonlyArray<Entry>) =>
  entries.some((entry) => Entry.guards.ToolCall(entry) || Entry.guards.Assistant(entry));

const given = (entry: Entry) =>
  Entry.guards.User(entry) || (Entry.guards.Message(entry) && entry.direction === "in");

/** The thread as it is now. */
export interface Now {
  readonly seq: number;
  /** Null when the conversation has not begun, or its place in it is not known. */
  readonly point: Point | null;
  /** The newest message has not reached the agent. */
  readonly undelivered: boolean;
}

export const make = <R>(deps: {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "list" | "put" | "remove">;
  /** The entries after `after` up to `upTo`, in order. */
  readonly entries: (after: number, upTo: number) => Effect.Effect<ReadonlyArray<Entry>, never, R>;
}) => {
  const { entries, kv } = deps;

  /** A turn starts, and `seq` is the newest entry: its message. */
  const put = (seq: number, point: Point | null) => kv.put(Stored, keyOf(seq), point);

  /**
   * The point before the entry `seq`. Null when it is not known, as in the middle of a turn: a
   * message that joined a turn has no point of its own.
   */
  const before = (seq: number, now: Now) =>
    Effect.gen(function* () {
      const [found] = yield* kv.list(Stored, POINTS, { start: keyOf(seq), limit: 1 });
      const upTo = found === undefined ? now.seq : Number(found[0].slice(POINTS.length));
      const between = yield* entries(seq - 1, upTo);

      // The point is from before one message. An earlier one here is in the conversation already.
      const messages = found !== undefined || now.undelivered ? 1 : 0;

      if (worked(between) || between.filter(given).length > messages) return null;

      return found === undefined ? now.point : found[1];
    });

  /** The points of turns that a rewind to the entry `seq` took back. */
  const dropFrom = (seq: number) =>
    Effect.gen(function* () {
      for (const [key] of yield* kv.list(Stored, POINTS, { start: keyOf(seq) }))
        yield* kv.remove(key);
    });

  return { put, before, dropFrom };
};
