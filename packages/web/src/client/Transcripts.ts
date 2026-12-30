import { Entry, partStart, ThreadSummary } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { readToOf } from "./Place.ts";
import * as Session from "./Session.ts";

/**
 * The messages of the last chats and threads that were open in this browser, in
 * IndexedDB: those that the chat opens with. One that opens shows them at once; then the server
 * sends them again, with what is new. Like the lists (Kept.ts) they belong to one server and token,
 * and go at sign-out. Nothing here fails: with no storage, nothing is kept.
 */

const STORE = "threads";
const BY_TIME = "at";

/** How many chats and threads are kept: those shown last. */
const MOST = 200;

/** The longest input or output of a tool that is kept whole. The server sends the rest. */
const LONGEST = 8 * 1024;

/** The part of a thread's view that is kept. */
const Transcript = Schema.Struct({
  summary: Schema.NullOr(ThreadSummary),
  entries: Schema.Array(Entry),
  /** As in the view of the thread (Feeds.ts). Missing in what an older version kept: all is there. */
  from: Schema.optional(Schema.NullOr(Schema.String)),
  older: Schema.optional(Schema.Boolean),
  above: Schema.optional(Schema.Array(Entry)),
  readTo: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Transcript = typeof Transcript.Type;

const Row = Schema.Struct({ transcript: Transcript });

const keyOf = (owner: string, threadId: string) => `${owner} ${threadId}`;

const answer = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

const open = () => {
  const request = globalThis.indexedDB.open(Session.TRANSCRIPTS, 1);

  request.addEventListener("upgradeneeded", () => {
    request.result.createObjectStore(STORE, { keyPath: "key" }).createIndex(BY_TIME, "at");
  });

  return answer(request);
};

/** Run `act` on the store; its connection closes after it, so that sign-out can delete all. */
const withStore = <A>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => Promise<A>) =>
  Effect.tryPromise(async () => {
    const database = await open();

    try {
      return await act(database.transaction(STORE, mode).objectStore(STORE));
    } finally {
      database.close();
    }
  });

const shorten = (text: string) => (text.length > LONGEST ? text.slice(0, LONGEST) : text);

/** The entries with long tool texts cut. */
export const toKeep = (entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
  entries.map((entry) => {
    if (Entry.guards.ToolCall(entry)) return { ...entry, input: shorten(entry.input) };

    return Entry.guards.ToolResult(entry) ? { ...entry, output: shorten(entry.output) } : entry;
  });

/** Only what a chat opens with: a few messages above the place that the person read to, and the rest. */
export const opening = (transcript: Transcript) => {
  const { above = [], entries, from = null, older = false, readTo = null, summary } = transcript;

  const read = readTo === null ? entries : entries.filter(({ id }) => Number(id) <= Number(readTo));

  const start = partStart(read);
  const first = entries[start];
  const task = [...above, ...entries].find(Entry.guards.User);

  return start === 0 || first === undefined
    ? { summary, entries, from, older, above, readTo }
    : {
        summary,
        entries: entries.slice(start),
        from: first.id,
        older: true,
        // The server sends the others.
        above: task === undefined ? [] : [task],
        readTo,
      };
};

/** The kept messages of a thread. */
export const read = (owner: string, threadId: string) =>
  withStore("readonly", (store) => answer(store.get(keyOf(owner, threadId)))).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Row)),
    Effect.map((row) => opening(row.transcript)),
    Effect.timeout("1 second"),
    Effect.option,
  );

/** Threads deleted on this page. One may still be on show, and must not be kept again. */
const deleted = new Set<string>();

/** Keep a thread's messages for `owner`, unless the person signed out since. */
export const keep = (owner: string, threadId: string, view: Transcript) =>
  Effect.suspend(() =>
    owner !== Session.owner() || deleted.has(threadId)
      ? Effect.void
      : withStore("readwrite", async (store) => {
          const shown = opening({ ...view, readTo: readToOf(threadId) ?? view.readTo });

          const transcript = Schema.encodeSync(Transcript)({
            ...shown,
            entries: toKeep(shown.entries),
          });

          await answer(store.put({ key: keyOf(owner, threadId), at: Date.now(), transcript }));

          const keys = await answer(store.index(BY_TIME).getAllKeys());

          await Promise.all(
            keys.slice(0, Math.max(0, keys.length - MOST)).map((key) => answer(store.delete(key))),
          );
        }),
  ).pipe(Effect.ignore);

/** Forget one thread: the person may not see it any more. */
export const forget = (owner: string, threadId: string) =>
  withStore("readwrite", (store) => answer(store.delete(keyOf(owner, threadId)))).pipe(
    Effect.ignore,
  );

/** Forget a thread that was deleted, for good. */
export const ForgetMessages = Command.make(
  "farstep/ForgetMessages",
  { args: { threadId: Schema.String } },
  ({ threadId }) =>
    Effect.suspend(() => {
      const owner = Session.owner();

      deleted.add(threadId);

      return owner === null ? Effect.void : forget(owner, threadId);
    }),
);

/** Forget what is not `owner`'s; everything for null. Only the keys are read. */
export const forgetOthers = (owner: string | null) =>
  withStore("readwrite", async (store) => {
    const keys = await answer(store.getAllKeys());

    await Promise.all(
      keys
        .filter((key) => owner === null || !String(key).startsWith(keyOf(owner, "")))
        .map((key) => answer(store.delete(key))),
    );
  }).pipe(Effect.timeout("2 seconds"), Effect.ignore);
