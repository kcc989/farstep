import * as Effect from "effect/Effect";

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
