import type { PendingMemory } from "@farstep/contract/Project";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import * as Git from "./Git.ts";
import { profileOf } from "./AgentMemory.ts";
import { appendTo, isMemoryPath, rank, refusal, replaceOnce, search } from "./Memory.ts";
import { callTool, type Deps } from "./MemoryMcp.ts";
import type { Repo } from "./MemoryRepo.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

/** A memory repository held in a Map, with the same surface as the git one. */
const fakeRepo = (initial: Record<string, string>) => {
  const files = new Map(Object.entries(initial));
  const commits: Array<string> = [];

  const repo: Repo = {
    name: "fake",
    list: Effect.sync(() => [...files.keys()].toSorted()),
    read: (path: string) => Effect.sync(() => files.get(path) ?? null),
    readAt: (_ref: string, path: string) => Effect.sync(() => files.get(path) ?? null),
    files: Effect.sync(() => [...files].map(([path, content]) => ({ path, content }))),
    change: (
      planned: ReadonlyArray<string>,
      plan: Parameters<Repo["change"]>[1],
      message: string,
    ) =>
      Effect.gen(function* () {
        const changes = yield* plan(
          new Map(planned.map((path) => [path, files.get(path) ?? null])),
        );

        if (changes.length === 0) return null;

        for (const change of changes) {
          if (change.content === null) files.delete(change.path);
          else files.set(change.path, change.content);
        }

        commits.push(message);

        return "c".repeat(40);
      }),
    history: () => Effect.succeed([]),
  };

  return { repo, files, commits };
};

const setup = (worker: boolean) => {
  const general = fakeRepo({
    "MEMORY.md": "# Memory index\n",
    "preferences.md": "- Short replies\n",
  });

  const project = fakeRepo({ "MEMORY.md": "# Memory index\n" });
  const proposed: Array<PendingMemory> = [];

  const deps: Deps = {
    scopes: ["general", "project"],
    caller: { projectId: "prj_1", threadId: "thr_1", threadTitle: "Fix login", worker },
    author: { name: "Fix login", email: "thr_1@farstep.internal" },
    open: (scope) => Effect.succeed(scope === "general" ? general.repo : project.repo),
    propose: (change) => Effect.sync(() => proposed.push(change)),
    recall: () => Effect.succeed(null),
  };

  const run = (name: string, args: Readonly<Record<string, string>>) =>
    Effect.runPromise(
      callTool(deps, { name, arguments: args }).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  return { general, project, proposed, run };
};

describe("memory rules", () => {
  it("allows only relative Markdown paths", () => {
    expect(isMemoryPath("people/casey.md")).toBe(true);
    expect(isMemoryPath("../secrets.md")).toBe(false);
    expect(isMemoryPath("/abs.md")).toBe(false);
    expect(isMemoryPath("notes.txt")).toBe(false);
  });

  it("replaces a passage only when it occurs once", () => {
    expect(replaceOnce("a.md", "x y x", "x", "z")).toMatchObject({ ok: false });
    expect(replaceOnce("a.md", "x y", "y", "z")).toEqual({ ok: true, content: "x z" });
    expect(appendTo("a", "b")).toBe("a\nb\n");
    expect(refusal([], { path: "a.md", content: "x".repeat(20_000) })).toContain("longer");
  });

  it("finds lines with every word", () => {
    const hits = search(
      "general",
      [{ path: "p.md", content: "likes short replies\nother" }],
      "short REPLIES",
      10,
    );

    expect(hits).toEqual([
      { scope: "general", path: "p.md", line: 1, text: "likes short replies" },
    ]);
  });
});

describe("memory recall", () => {
  it("answers a plain question that no line repeats in full", () => {
    const hits = rank(
      "general",
      [{ path: "p.md", content: "# Notes\nCasey deploys on Tuesday\nLikes short replies" }],
      "When does the owner want deployments to happen?",
      5,
    );

    expect(hits.map((hit) => hit.line)).toEqual([2]);
  });

  it("names a project's profile as Agent Memory allows", () => {
    expect(profileOf("prj_74897bd9e4ee4d6e980e")).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
  });
});

describe("memory tools", () => {
  it("queues a worker's change to general memory for the owner", async () => {
    const { general, proposed, run } = setup(true);

    const result = await run("memory_append", {
      scope: "general",
      path: "preferences.md",
      text: "- No emoji",
    });

    expect(result.text).toContain("Queued");
    expect(general.files.get("preferences.md")).toBe("- Short replies\n");
    expect(proposed[0]).toMatchObject({
      path: "preferences.md",
      content: "- Short replies\n- No emoji\n",
      threadId: "thr_1",
    });
  });
});

describe("git writer", () => {
  it("builds a commit whose tree keeps untouched entries", async () => {
    const reader: Git.TreeReader<never> = {
      tree: () => Effect.succeed([{ name: "keep.md", mode: "100644", hash: "a".repeat(40) }]),
    };

    const built = await Effect.runPromise(
      Git.buildCommit(
        {
          remote: "",
          token: "",
          branch: "main",
          head: { commit: "b".repeat(40), tree: "c".repeat(40) },
          changes: [{ path: "notes/new.md", content: "hi\n" }],
          message: "write notes/new.md",
          author: { name: "Owner", email: "owner@farstep.internal" },
          at: 1_700_000_000,
        },
        reader,
      ),
    );

    expect(built.objects.map((object) => object.kind)).toEqual(["blob", "tree", "tree", "commit"]);
    expect(built.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});
