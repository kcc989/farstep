import type { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import type * as Kv from "./Kv.ts";
import * as Option from "effect/Option";
import * as Checkpoint from "./Checkpoint.ts";
import { aroundMessage, CARRY_LIMIT, conversationLines } from "./Recent.ts";
import type { Files } from "./WorkTree.ts";

/**
 * Keeps a worker's checkpoint in its thread's storage and puts it ahead of the conversation that
 * a new session gets. The transcript is the authority: a record that is missing, damaged, behind
 * or of another session is made again from it. A fault here never stops a turn: the session then
 * gets the conversation alone, as before.
 */

export const KEY = "checkpoint";

/** How the text of an earlier conversation starts. */
export const CARRY_OPEN = "<earlier-conversation>\n";

/** What the conversation of a worker may take, so that both together stay in its allowance. */
export const CONVERSATION_LIMIT = CARRY_LIMIT - Checkpoint.CHECKPOINT_LIMIT;

export interface Deps<R> {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put">;
  /** The thread as it is now. `seq` is its newest entry. */
  readonly now: Effect.Effect<Checkpoint.Scope & { readonly seq: number }, never, R>;
  /** The entries after `after` up to `upTo`, in order. */
  readonly entries: (after: number, upTo: number) => Effect.Effect<ReadonlyArray<Entry>, never, R>;
  /** The files in the workspace, or null when it does not run or does not answer. */
  readonly files: Effect.Effect<ReadonlyArray<Files> | null, never, R>;
}

/** Whether a prefix starts with an earlier conversation that has no checkpoint yet. */
export const lacksCheckpoint = (prefix: string | undefined): prefix is string =>
  prefix !== undefined &&
  prefix.startsWith(CARRY_OPEN) &&
  !prefix.startsWith(`${CARRY_OPEN}${Checkpoint.OPENING}`);

/** The whole message is in the text, and not only words like it. */
const blockIn = (text: string, entry: Entry) => {
  const line = conversationLines([entry])[0] ?? "";

  return (
    line !== "" &&
    ["\n\n", "\n</earlier-conversation>"].some((end) => text.includes(`\n\n${line}${end}`))
  );
};

export const make = <R>(deps: Deps<R>) => {
  const { kv } = deps;
  const stored = kv.get(Checkpoint.Checkpoint, KEY).pipe(Effect.map(Option.getOrNull));

  /** Store it, unless the thread was rewound since it was read. */
  const keep = (next: Checkpoint.Checkpoint) =>
    Effect.gen(function* () {
      const now = yield* deps.now;

      if (now.generation === next.generation && next.through <= now.seq)
        yield* kv.put(Checkpoint.Checkpoint, KEY, next);
    });

  /**
   * Take in what a turn did, at its end. `since`: the newest entry when the turn began, or null
   * when the workspace may have changed under it, so no check of it can be tied to the files.
   */
  const refresh = (since: number | null) =>
    Effect.gen(function* () {
      const now = yield* deps.now;
      const last = yield* stored;

      const goesOn =
        last !== null &&
        last.threadId === now.threadId &&
        last.generation === now.generation &&
        last.through <= now.seq;

      const next = goesOn
        ? Checkpoint.advance(last, yield* deps.entries(last.through, now.seq))
        : Checkpoint.at(last, now, yield* deps.entries(0, now.seq));

      const files = since !== null && Checkpoint.wantsFiles(next, since) ? yield* deps.files : null;

      yield* keep(files === null ? next : Checkpoint.stamped(next, files, since ?? 0));
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("thread: checkpoint not kept", cause)));

  /**
   * An earlier conversation with the checkpoint in it. `text` is the message that the session
   * gets: it is the one active request, so the checkpoint leaves it out.
   */
  const into = (carry: string, text: string) =>
    Effect.gen(function* () {
      if (!lacksCheckpoint(carry)) return carry;

      const now = yield* deps.now;
      const last = yield* stored;
      const said = yield* deps.entries(0, now.seq);
      const { after, before } = aroundMessage(said, text);
      const kept = Checkpoint.at(last, now, before);

      // One that is ahead of these entries has the message already, and is right for later.
      if (kept.through > 0 && (last?.generation !== now.generation || kept.through >= last.through))
        yield* keep(kept);

      const next = Checkpoint.withTrees(Checkpoint.advance(kept, after), last);
      const entries = new Map(said.map((entry) => [Number(entry.id), entry]));

      const block = Checkpoint.render(next, {
        files: yield* deps.files,
        has: (id) => {
          const entry = entries.get(id);

          return entry !== undefined && blockIn(carry, entry);
        },
        shows: (output) => carry.includes(output),
      });

      return `${CARRY_OPEN}${block}${carry.slice(CARRY_OPEN.length)}`;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("thread: no checkpoint for the new session", cause).pipe(
          Effect.as(carry),
        ),
      ),
    );

  return { refresh, into };
};
