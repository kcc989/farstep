import { ArtifactId, type ArtifactSummary } from "@farstep/contract/Artifact";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import { make } from "./Explanations.ts";

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const HEAD = "a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c";
const author = ThreadId.make("thr_author");

const service = () => {
  const stored = new Map<string, unknown>();
  const erased: Array<string> = [];

  const pages = make(
    {
      get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
        // SAFETY: the test reads each key with the schema that wrote it.
        Effect.sync(() => Option.fromNullishOr(stored.get(key) as S["Type"] | undefined)),
      put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
      remove: (key) => Effect.sync(() => stored.delete(key)),
      list: <S extends { readonly Type: unknown }>(_schema: S, prefix: string) =>
        // SAFETY: the test reads each key with the schema that wrote it.
        Effect.sync(() =>
          [...stored].flatMap(([key, value]) =>
            key.startsWith(prefix) ? [[key, value as S["Type"]] as const] : [],
          ),
        ),
    },
    (guide) => Effect.sync(() => void erased.push(guide)),
  );

  return { stored, erased, pages };
};

const page: ArtifactSummary = {
  id: ArtifactId.make("explain-import"),
  projectId: ProjectId.make("proj_a"),
  title: "Import",
  tools: [],
  version: 2,
  threadId: author,
  createdAt: 1,
  updatedAt: 1,
};

it("still shows the pages of the threads that explained changes before, and removes those threads", async () => {
  const { erased, pages, stored } = service();

  const old = {
    threadId: author,
    repository: "notes",
    guideId: ThreadId.make("thr_guide"),
    head: HEAD,
    state: "running",
    problem: null,
    page: { artifactId: page.id, version: 1, head: HEAD },
    startedAt: 1,
  };

  stored.set("explain:thr_author:notes", old);
  stored.set("explain:thr_author:docs", { ...old, repository: "docs", page: null });

  expect(await run(pages.list(null))).toMatchObject([{ repository: "notes", state: "done" }]);

  await run(pages.drop(author));
  expect(stored.size).toBe(0);
  expect(erased).toEqual(["thr_guide", "thr_guide"]);
});
