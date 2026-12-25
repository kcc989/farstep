import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactId, type ArtifactSummary } from "@farstep/contract/Artifact";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import { EXPLAIN_GUIDE } from "./ExplainGuide.ts";
import { changeOf, isLargeSize, make } from "./Explanations.ts";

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

it("keeps the pages off for an owner who turned them off", async () => {
  const { stored, pages } = service();

  expect((await run(pages.settings)).auto).toBe(true);

  stored.set("explain-settings", { auto: false, model: null });
  expect((await run(pages.settings)).auto).toBe(false);
});

it("links a change to the page whose head names it, and to no other page", async () => {
  const { pages } = service();

  await run(pages.saved(page, "<h1>A chart</h1>"));
  expect(await run(pages.list(author))).toEqual([]);

  await run(pages.saved(page, `<meta name="explains" content="kcc989/Notes@${HEAD}">`));

  expect(await run(pages.list(author))).toMatchObject([
    {
      repository: "kcc989/Notes",
      state: "done",
      page: { artifactId: page.id, version: 2, head: HEAD },
    },
  ]);
});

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

it("reads the size of a change from git's numbers", () => {
  const four = ["a", "b", "c", "d"].map((name) => `100\t25\tsrc/${name}.ts`).join("\n");

  expect(isLargeSize(`${four}\n`)).toBe(true);
  expect(isLargeSize(four.replace("100", "-"))).toBe(false);
  expect(isLargeSize("")).toBe(false);
});

it("gives an agent a check that finds code that is not in git", () => {
  const root = mkdtempSync(join(tmpdir(), "farstep-explain-"));
  const git = (...args: ReadonlyArray<string>) => execFileSync("git", args, { cwd: root });

  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "one\nif (a && b < c) {\n  two\n}\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-qm", "a");

  const script = EXPLAIN_GUIDE.split("\n")
    .slice(EXPLAIN_GUIDE.split("\n").findIndex((line) => line.startsWith("curl -s ")))
    .join("\n")
    .replace(/^curl -s \S+ \|/, "cat page.html |")
    .split("\n\n")[0];

  const check = (code: string) => {
    writeFileSync(
      join(root, "page.html"),
      `<pre class="x" data-file="src/a.ts" data-from="2">${code}</pre>`,
    );

    return execFileSync("sh", ["-c", script ?? ""], { cwd: root, encoding: "utf8" });
  };

  expect(check("if (a &amp;&amp; b &lt; c) {\n  <b>two</b>")).toContain(
    "1 pieces of code, 0 wrong",
  );
  expect(check("if (a) {\n  two")).toContain("1 wrong");
});

it("takes only a whole commit from a page", () => {
  expect(changeOf('<meta name="explains" content="a/b@55b3d76">')).toBeNull();
});
