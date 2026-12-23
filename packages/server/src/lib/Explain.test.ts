import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { check, codeOf, readScript, rowsOf, sourcesOf, type Submission } from "./Explain.ts";
import { render } from "./ExplainPage.ts";

const STORE = `export const store = new Map();

export const save = (key, value) => {
  store.set(key, value);
};

export const load = (key) => {
  return store.get(key);
};
`;

/** A repository on disk: "main" has the old route, the checkout adds a store to it. */
const checkout = () => {
  const root = mkdtempSync(join(tmpdir(), "farstep-explain-"));
  const dir = join(root, "notes app");

  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();

  mkdirSync(dir);
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "route.ts"), "export const route = () => {\n  return null;\n};\n");
  writeFileSync(join(dir, "same.ts"), "export const same = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "First");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "-b", "change");
  writeFileSync(join(dir, "store.ts"), STORE);
  writeFileSync(join(dir, "route.ts"), "export const route = () => {\n  return load(1);\n};\n");
  git("add", ".");
  git("commit", "-q", "-m", "Keep notes in memory\n\nA database is too slow for this page.");

  return { root, head: git("rev-parse", "HEAD") };
};

const route = { path: "route.ts", code: "return load(1);" };

const PAGE: Submission = {
  title: "Notes in memory",
  summary: "The route now reads from `store`.",
  differences: [
    {
      before: "The route gave nothing.",
      after: "It gives the note.",
      source: { path: "route.ts", code: "return null;", removed: true },
    },
  ],
  parts: [
    { id: "route", name: "Route", does: "Answers a request.", sources: [route] },
    {
      id: "store",
      name: "Store",
      does: "Keeps notes.",
      sources: [
        { path: "./store.ts", code: "export const load = (key) => {\nreturn store.get(key);" },
      ],
    },
    {
      id: "same",
      name: "Same",
      does: "Is one.",
      sources: [{ path: "same.ts", code: "export const same = 1;" }],
    },
  ],
  links: [
    { from: "route", to: "store", does: "loads" },
    { from: "store", to: "same", does: "uses" },
  ],
  flows: [
    {
      name: "A read",
      steps: [
        { part: "route", to: "store", text: "Calls `load()`.", source: route },
        {
          part: "store",
          text: "Finds it.",
          source: { path: "store.ts", code: "return store.get(key);" },
        },
      ],
    },
  ],
  choices: [
    {
      choice: "Memory",
      gain: "No calls.",
      cost: "A restart loses the notes.",
      reason: "A database is too slow for this page.",
      source: { path: "store.ts", code: "export const store = new Map();" },
    },
  ],
};

const { root, head } = checkout();

const script = readScript("notes app", null, "main", sourcesOf(PAGE), "mark-1").replaceAll(
  "/workspace/",
  `${root}/`,
);

const code = codeOf(
  execFileSync("sh", ["-c", script], { encoding: "utf8" }),
  "mark-1",
  "notes",
  [],
);

const problemsOf = (given: Submission) => {
  const result = check(given, code);

  return "problems" in result ? result.problems.join("\n") : "";
};

it("shows the file's own lines from git, and takes new and changed from the diff", () => {
  const result = check(PAGE, code);

  if (!("content" in result)) throw new Error(result.problems.join("\n"));

  const { content } = result;

  expect(content.head).toBe(head);
  expect(content.total).toEqual({ files: 2, additions: 10, deletions: 1 });
  expect(content.parts.map((part) => [part.state, part.row])).toEqual([
    ["changed", 0],
    ["new", 1],
    ["same", 2],
  ]);
  expect(content.parts[1]?.code[0]).toEqual({
    path: "store.ts",
    from: 7,
    lines: ["export const load = (key) => {", "  return store.get(key);"],
    added: [7, 8],
    removed: false,
  });
  expect(content.differences[0]?.code).toMatchObject({ lines: ["return null;"], removed: true });
});

it("refuses what the code does not show", () => {
  const [first, ...others] = PAGE.parts;

  const withSource = (path: string, lines: string) =>
    problemsOf({
      ...PAGE,
      parts: first === undefined ? [] : [{ ...first, sources: [{ path, code: lines }] }, ...others],
    });

  expect(withSource("gone.ts", "x")).toContain("no such file");
  expect(withSource("route.ts", "return load(2);")).toContain("are not in the file");
  expect(withSource("store.ts", "};")).toContain("there 2 times");
  expect(problemsOf({ ...PAGE, summary: "Uses `redis`." })).toContain("`redis` is not in");
  expect(
    problemsOf({
      ...PAGE,
      choices: (PAGE.choices ?? []).map((item) => ({ ...item, reason: "It is safer." })),
    }),
  ).toContain("not in the author's words");
  expect(problemsOf({ ...PAGE, links: PAGE.links.slice(0, 1) })).toContain('"same" has no link');
});

it("puts a part below all that lead to it, also when the links make a circle", () => {
  const rows = rowsOf(
    ["a", "b", "c"],
    [
      { from: "a", to: "c" },
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "a" },
    ],
  );

  expect([...rows.values()]).toEqual([0, 1, 2]);
});

it("keeps the agent's words from ending the page's script", () => {
  const given = { ...PAGE, title: "</script><img src=x>", summary: "</script><script>alert(1)" };
  const result = check(given, code);

  if (!("content" in result)) throw new Error(result.problems.join("\n"));

  const html = render(result.content);

  expect(html.match(/<\/script>/g)).toHaveLength(2);
  expect(html).not.toContain("<img");
});
