import {
  ARTIFACT_COUNT_LIMIT,
  ARTIFACT_DATA_COUNT_LIMIT,
  ARTIFACT_DATA_VALUE_LIMIT,
  type ArtifactDataReply,
  type ArtifactDataRequest,
  isArtifactDataKey,
} from "@farstep/contract/Artifact";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Kv from "./Kv.ts";

/**
 * An artifact's saved data: JSON values by key, in the project's Durable
 * Object storage (`artd:<artifact>:<key>`), with a count per artifact
 * (`artn:<artifact>`). The page reads and writes it through the app's bridge,
 * and agents through the `artifacts` MCP server; both come through `run`. The
 * data belongs to the artifact, not to a version, so a new version keeps it.
 */

type Store = Effect.Success<typeof Kv.make>;

const Stored = Schema.Struct({ json: Schema.String, at: Schema.Number });

const Count = Schema.Number;

/** The most values one list answer holds, and the most characters of them. */
export const LIST_LIMIT = 200;

const LIST_CHARS = 400_000;

const prefixOf = (id: string) => `artd:${id}:`;

const countKey = (id: string) => `artn:${id}`;

const ok = (json: string): ArtifactDataReply => ({ ok: true, json });

const refuse = (message: string): ArtifactDataReply => ({ ok: false, message });

const BAD_KEY =
  'A key starts with a letter or digit and holds letters, digits and . _ : / - only, at most 120, such as "task/42".';

const isJson = (text: string) => {
  try {
    JSON.parse(text);

    return true;
  } catch {
    return false;
  }
};

/** `{ items, next }` as JSON text. The stored values are JSON already. */
const listJson = (
  items: ReadonlyArray<{ readonly key: string; readonly json: string; readonly at: number }>,
  next: string | null,
) =>
  `{"items":[${items
    .map((item) => `{"key":${JSON.stringify(item.key)},"value":${item.json},"at":${item.at}}`)
    .join(",")}],"next":${JSON.stringify(next)}}`;

export const make = (kv: Store) => {
  // One change at a time, so the count stays true.
  const lock = Semaphore.makeUnsafe(1);

  const count = (id: string) =>
    kv.get(Count, countKey(id)).pipe(Effect.map(Option.getOrElse(() => 0)));

  const list = (id: string, prefix: string, after: string, limit: number) =>
    Effect.gen(function* () {
      const base = prefixOf(id);
      const wanted = Math.max(1, Math.min(LIST_LIMIT, Math.trunc(limit) || LIST_LIMIT));

      // One more than wanted shows whether there is a next page.
      const from = `${base}${prefix}`;
      const next = `${base}${after}\u0000`;

      const rows = yield* kv.list(Stored, from, {
        start: after === "" || next < from ? from : next,
        limit: wanted + 1,
      });

      const items: Array<{ readonly key: string; readonly json: string; readonly at: number }> = [];
      let chars = 0;

      for (const [key, value] of rows.slice(0, wanted)) {
        chars += value.json.length;

        if (items.length > 0 && chars > LIST_CHARS) break;

        items.push({ key: key.slice(base.length), json: value.json, at: value.at });
      }

      const more = items.length < rows.length;

      return ok(listJson(items, more ? (items.at(-1)?.key ?? null) : null));
    });

  /** `known`: the project has the artifact. Without it an agent may fill the data first. */
  const set = (id: string, key: string, json: string, known: boolean) =>
    Effect.gen(function* () {
      if (json.length > ARTIFACT_DATA_VALUE_LIMIT)
        return refuse(
          `The value is longer than ${ARTIFACT_DATA_VALUE_LIMIT} characters. Keep each item under its own key.`,
        );

      if (!isJson(json)) return refuse("The value is not JSON.");

      const full = `${prefixOf(id)}${key}`;

      if (Option.isNone(yield* kv.get(Stored, full))) {
        const held = yield* count(id);

        if (!known && held === 0) {
          const all = yield* kv.list(Count, "artn:");

          if (all.length >= ARTIFACT_COUNT_LIMIT)
            return refuse(`Too many artifacts hold data. Save the artifact ${id} first.`);
        }

        if (held >= ARTIFACT_DATA_COUNT_LIMIT)
          return refuse(
            `This artifact already holds ${ARTIFACT_DATA_COUNT_LIMIT} values. Delete some first.`,
          );

        yield* kv.put(Count, countKey(id), held + 1);
      }

      yield* kv.put(Stored, full, { json, at: Date.now() });

      return ok("null");
    }).pipe(Semaphore.withPermit(lock));

  const remove = (id: string, key: string) =>
    Effect.gen(function* () {
      const full = `${prefixOf(id)}${key}`;

      if (Option.isNone(yield* kv.get(Stored, full))) return ok("null");

      yield* kv.remove(full);
      yield* kv.put(Count, countKey(id), Math.max(0, (yield* count(id)) - 1));

      return ok("null");
    }).pipe(Semaphore.withPermit(lock));

  /** Answer one request. A refusal is an answer, not a failure. */
  const run = (id: string, request: ArtifactDataRequest, known: boolean) =>
    Effect.gen(function* () {
      // Not saved data: the Api answers it from the whole project (lib/PageProject.ts).
      if (request.op === "project") return refuse("Only an artifact can read its project.");

      if (request.op === "list")
        return yield* list(id, request.prefix, request.after, request.limit);

      if (!isArtifactDataKey(request.key)) return refuse(BAD_KEY);

      if (request.op === "set") return yield* set(id, request.key, request.json, known);

      if (request.op === "delete") return yield* remove(id, request.key);

      const found = yield* kv.get(Stored, `${prefixOf(id)}${request.key}`);

      return ok(Option.isSome(found) ? found.value.json : "null");
    });

  /** Remove all of one artifact's data: the artifact is gone. */
  const clear = (id: string) =>
    Effect.gen(function* () {
      const base = prefixOf(id);

      for (;;) {
        const rows = yield* kv.list(Stored, base, { limit: 100 });

        if (rows.length === 0) break;

        for (const [key] of rows) yield* kv.remove(key);
      }

      yield* kv.remove(countKey(id));
    }).pipe(Semaphore.withPermit(lock));

  return { run, count, clear };
};

export type ArtifactData = ReturnType<typeof make>;
