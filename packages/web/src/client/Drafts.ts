import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Text typed in a thread's message box and not sent, kept on this device, one per thread. */

const keyOf = (threadId: string) => `farstep.draft.${threadId}`;

export const readDraft = (threadId: string) => {
  try {
    return globalThis.localStorage.getItem(keyOf(threadId)) ?? "";
  } catch {
    return "";
  }
};

/** With no storage in this browser window, a draft lasts as long as its page. */
export const keepDraft = (threadId: string, text: string) =>
  Effect.sync(() => {
    try {
      if (text.trim() === "") globalThis.localStorage.removeItem(keyOf(threadId));
      else globalThis.localStorage.setItem(keyOf(threadId), text);
    } catch {
      // Nothing to keep it in.
    }
  });

/** One text before the other, as two paragraphs, when both have words. */
export const joinDrafts = (first: string, then: string) =>
  then.trim() === "" ? first : first.trim() === "" ? then : `${first.trimEnd()}\n\n${then}`;

/** The message that the draft answers (Reply): its entry, and its start in plain words. */
export const Answering = Schema.Struct({ id: Schema.String, text: Schema.String });

export type Answering = typeof Answering.Type;

const answeringKey = (threadId: string) => `farstep.reply.${threadId}`;

const answeringFrom = Schema.decodeUnknownOption(Schema.fromJsonString(Answering));

export const readAnswering = (threadId: string): Answering | null => {
  try {
    return Option.getOrNull(
      answeringFrom(globalThis.localStorage.getItem(answeringKey(threadId)) ?? ""),
    );
  } catch {
    return null;
  }
};

/** Kept with the draft: without it, "Yes, do that" would answer something else. */
export const keepAnswering = (threadId: string, answering: Answering | null) =>
  Effect.sync(() => {
    try {
      if (answering === null) globalThis.localStorage.removeItem(answeringKey(threadId));
      else globalThis.localStorage.setItem(answeringKey(threadId), JSON.stringify(answering));
    } catch {
      // Nothing to keep it in.
    }
  });
