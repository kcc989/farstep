import { ArtifactId } from "@farstep/contract/Artifact";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import * as ArtifactStore from "./ArtifactStore.ts";
import type { ArtifactBlock } from "./Artifacts.ts";

/** Durable Object storage in a Map, with the same JSON round trip as Kv. */
const memoryKv = () => {
  const rows = new Map<string, string>();

  const kv = {
    get: <S extends Schema.Codec<unknown, unknown>>(schema: S, key: string) =>
      Effect.sync(() => {
        const raw = rows.get(key);

        return raw === undefined
          ? Option.none<S["Type"]>()
          : Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw);
      }),
    put: <S extends Schema.Codec<unknown, unknown>>(schema: S, key: string, value: S["Type"]) =>
      Effect.sync(() => {
        rows.set(key, Schema.encodeSync(Schema.fromJsonString(schema))(value));
      }),
    list: <S extends Schema.Codec<unknown, unknown>>(schema: S, prefix: string) =>
      Effect.sync(() =>
        [...rows]
          .filter(([key]) => key.startsWith(prefix))
          .toSorted(([a], [b]) => (a < b ? -1 : 1))
          .flatMap(([key, raw]) =>
            Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw), {
              onNone: () => [],
              onSome: (value): Array<readonly [string, S["Type"]]> => [[key, value]],
            }),
          ),
      ),
    remove: (key: string) => Effect.sync(() => void rows.delete(key)),
  };

  return kv;
};

/** Run a test with the store over a Map. */
const run = (effect: Effect.Effect<void, never, unknown>) =>
  // SAFETY: the store reaches Durable Object storage only through memoryKv, which needs no services.
  Effect.runPromise(effect as Effect.Effect<void>);

const doc: ArtifactBlock = {
  id: "plan",
  title: "Plan",
  html: "# Plan\n\nShip it.",
  format: "markdown",
  tools: [],
};

const projectId = ProjectId.make("prj_1");
const threadId = ThreadId.make("thr_1");

describe("ArtifactStore", () => {
  it("keeps a document's format, and an owner's edit as a new version", () =>
    Effect.gen(function* () {
      const store = ArtifactStore.make(memoryKv());

      yield* store.save(doc, projectId, threadId);

      const edited = yield* store.edit("plan", "# Plan\n\nShip it on Friday.", 1);

      expect(edited.stale).toBe(false);
      expect(edited.summary?.version).toBe(2);
      // The comments still go to the thread that wrote the document.
      expect(edited.summary?.threadId).toBe(threadId);

      const view = yield* store.view(ArtifactId.make("plan"), null);

      expect(view?.current).toMatchObject({
        format: "markdown",
        author: "owner",
        html: "# Plan\n\nShip it on Friday.",
      });
      expect(view?.versions).toEqual([1, 2]);
    }).pipe(run));

  it("refuses an edit of a version that is no longer the latest", () =>
    Effect.gen(function* () {
      const store = ArtifactStore.make(memoryKv());

      yield* store.save(doc, projectId, threadId);
      yield* store.save({ ...doc, html: "# Plan\n\nNew plan." }, projectId, threadId);

      const edited = yield* store.edit("plan", "mine", 1);

      expect(edited.stale).toBe(true);
      expect(edited.summary?.version).toBe(2);
    }).pipe(run));

  it("edits documents only", () =>
    Effect.gen(function* () {
      const store = ArtifactStore.make(memoryKv());

      yield* store.save({ ...doc, format: "html", html: "<p>x</p>" }, projectId, threadId);

      expect((yield* store.edit("plan", "x", 1)).summary).toBeNull();
      expect((yield* store.edit("nothing", "x", 1)).summary).toBeNull();
    }).pipe(run));
});
