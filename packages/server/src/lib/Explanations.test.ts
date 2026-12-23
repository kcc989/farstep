import { ArtifactId } from "@farstep/contract/Artifact";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import { type Deps, make, modelFor } from "./Explanations.ts";

const author = ThreadId.make("thr_author");
const guide = ThreadId.make("thr_guide1");

const summaryOf = (id: ThreadId, state: ThreadSummary["state"], head = ""): ThreadSummary => ({
  id,
  projectId: ProjectId.make("proj_a"),
  kind: id === author ? "worker" : "reviewer",
  title: "Add import",
  state,
  waitingReason: null,
  reauthUrl: null,
  branch: "farstep/add-import",
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 1,
  changes:
    head === ""
      ? []
      : [
          {
            repository: "notes",
            url: null,
            branch: "farstep/add-import",
            base: "main",
            head,
            patch: "p",
            commits: 1,
            files: 1,
            insertions: 1,
            deletions: 0,
            state: "open",
          },
        ],
});

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

/** A project with one thread, whose change has four files of this many lines. */
const project = (lines: number) => {
  const stored = new Map<string, unknown>();
  const sent: Array<string> = [];
  const erased: Array<string> = [];
  const now = { thread: summaryOf(author, "Idle", "a1"), inReview: false, lines };
  let made = 0;

  const kv: Deps["kv"] = {
    get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
      // SAFETY: the test reads each key with the schema that wrote it.
      Effect.sync(() => Option.fromUndefinedOr(stored.get(key) as S["Type"] | undefined)),
    put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
    list: <S extends { readonly Type: unknown }>(_schema: S, prefix: string) =>
      Effect.sync(() =>
        [...stored].flatMap(([key, value]): Array<readonly [string, S["Type"]]> =>
          // SAFETY: the test reads each prefix with the schema that wrote it.
          key.startsWith(prefix) ? [[key, value as S["Type"]]] : [],
        ),
      ),
    remove: (key) => Effect.sync(() => void stored.delete(key)),
  };

  const service = make({
    kv,
    thread: () => Effect.sync(() => now.thread),
    repositories: Effect.succeed([{ slug: "notes", defaultBranch: "main", host: "farstep" }]),
    newThreadId: () => ThreadId.make(`thr_guide${(made += 1)}`),
    open: (id) => Effect.succeed(summaryOf(id, "Idle")),
    send: (_id, _model, target) => Effect.sync(() => void sent.push(target.head)),
    taskOf: () => Effect.succeed("Import notes from CSV."),
    diffOf: () =>
      Effect.sync(() =>
        ["a.ts", "b.ts", "c.ts", "d.ts"].map((path) => ({
          path,
          previousPath: null,
          status: "modified" as const,
          additions: now.lines,
          deletions: 0,
          patch: null,
        })),
      ),
    inReview: () => Effect.sync(() => now.inReview),
    erase: (id) => Effect.sync(() => void erased.push(id)),
  });

  const endTurn = () =>
    run(service.guideChanged(summaryOf(guide, "Working"), summaryOf(guide, "Idle")));

  const save = (head: string) =>
    run(service.saved(guide, { artifactId: ArtifactId.make("explain-1"), version: 1, head }));

  return { service, now, sent, erased, stored, endTurn, save };
};

it("explains a large change once, after its reviews, and not again for a new commit", async () => {
  const { service, now, sent, save, endTurn } = project(200);

  now.inReview = true;
  await run(service.advance(author));
  expect(sent).toEqual([]);

  now.inReview = false;
  await run(service.advance(author));
  await run(service.advance(author));
  expect(sent).toEqual(["a1"]);

  await save("a1");
  await endTurn();
  expect((await run(service.list(author)))[0]).toMatchObject({ state: "done", problem: null });

  now.thread = summaryOf(author, "Idle", "b2");
  await run(service.advance(author));
  expect(sent).toEqual(["a1"]);
  expect(await run(service.ofPage("explain-1"))).toMatchObject({ old: true, running: false });

  // The old page stays while the owner's new one is made.
  expect(await run(service.startNow(author, null))).toBe(null);
  expect(sent).toEqual(["a1", "b2"]);
  expect((await run(service.list(author)))[0]).toMatchObject({
    state: "running",
    guideId: guide,
    page: { head: "a1" },
  });
});

it("leaves a small change alone until a person asks, or it grows", async () => {
  const { service, now, sent } = project(20);

  await run(service.advance(author));
  expect(sent).toEqual([]);

  now.lines = 200;
  now.thread = summaryOf(author, "Working", "b2");
  await run(service.advance(author));
  expect(sent).toEqual([]);

  now.thread = summaryOf(author, "Idle", "b2");
  await run(service.saveSettings({ auto: false, model: null }));
  await run(service.advance(author));
  expect(sent).toEqual([]);

  await run(service.startNow(author, "notes"));
  expect(sent).toEqual(["b2"]);
});

it("says so when the agent ends with no page, and goes away with the thread", async () => {
  const { service, endTurn, erased, stored } = project(200);

  await run(service.advance(author));
  await endTurn();

  const [item] = await run(service.list(author));

  expect(item?.state).toBe("failed");
  expect(item?.problem).toContain("stopped");

  await run(service.drop(author));
  expect(erased).toEqual([guide]);
  expect(stored.size).toBe(0);
});

it("takes a small model of the threads' account when the owner chose none", () => {
  const threads = { credentialId: CredentialId.make("cred_1"), model: "big" };
  const own = { credentialId: CredentialId.make("cred_2"), model: "mine" };

  expect(modelFor(null, threads, [{ id: "cred_1", provider: "anthropic-key" }])?.model).toBe(
    "claude-haiku-5-5",
  );
  expect(modelFor(null, threads, [])).toEqual(threads);
  expect(modelFor(own, threads, [])).toEqual(own);
});
