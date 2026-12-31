import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command } from "effect/ui";
import { joinDrafts, keepDraft, readDraft } from "./Drafts.ts";

/**
 * Words typed in search that go on to a message box: of a new chat (`NEW_CHAT`), or of the thread
 * with this id. Its page can be open already, or open only now, so they wait here until it takes
 * them. They are never sent by themselves: a half-typed search must not start paid work.
 */

export const NEW_CHAT = "new";

const HANDED = "farstep-words";

const waiting = new Map<string, string>();

export const HandWords = Command.make(
  "farstep/HandWords",
  { args: { words: Schema.NullOr(Schema.Struct({ to: Schema.String, text: Schema.String })) } },
  ({ words }) =>
    Effect.sync(() => {
      if (words === null) return;

      waiting.set(words.to, words.text);
      globalThis.dispatchEvent(new Event(HANDED));
    }),
);

/**
 * Text that was not sent, for a page that may be gone: into the message box when the thread is
 * open again, else with the draft that waits there.
 */
export const giveBack = (threadId: string, text: string) =>
  Effect.gen(function* () {
    waiting.set(threadId, text);
    globalThis.dispatchEvent(new Event(HANDED));

    yield* Effect.sleep("1 second");

    if (waiting.get(threadId) !== text) return;

    waiting.delete(threadId);
    yield* keepDraft(threadId, joinDrafts(text, readDraft(threadId)));
  });

/** The words for one message box: those that wait, then those that come while its page is open. */
export const wordsFor = (to: string): Stream.Stream<string> =>
  Stream.fromEventListener(globalThis, HANDED).pipe(
    Stream.map(() => undefined),
    Stream.merge(Stream.make(undefined)),
    Stream.flatMap(() => {
      const text = waiting.get(to);

      waiting.delete(to);

      return text === undefined ? Stream.empty : Stream.make(text);
    }),
  );
