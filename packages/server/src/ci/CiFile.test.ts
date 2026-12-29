import { expect, it } from "vitest";
import { sameEverywhere } from "../lib/Checks.ts";
import { workerOf } from "./CiFile.ts";

interface Runner {
  readonly runner: (options: { name: string }) => Promise<Runner>;
}

interface Pipeline {
  readonly listed: () => Promise<void>;
  readonly begin: () => Promise<Runner>;
  readonly passed: (name: string) => Promise<void>;
  readonly reused: (name: string) => Promise<void>;
}

interface Entry {
  readonly run: (
    facts: Readonly<Record<string, string | boolean>>,
    asked: string | null,
    pipeline: Pipeline,
    passed: ReadonlyArray<string>,
  ) => Promise<void>;
}

const FILE = `export default {
  checks: { on: "push", run: async (ci) => { await ci.runner({ name: "test" }); } },
  tied: { on: "push", run: async (ci) => { if (ci.branch === ci.defaultBranch) await ci.runner({ name: "publish" }); } },
  both: { on: ["push", "merge"], run: async (ci) => { await ci.runner({ name: "both" }); } },
  deploy: { on: "merge", run: async (ci) => { await ci.runner({ name: "ship" }); } },
};`;

const url = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

/** Run the CI file as its Worker does, and list what it asked for. */
const play = async (event: string, asked: string | null, passed: ReadonlyArray<string>) => {
  const modules = workerOf(FILE).modules;

  const entry = String(modules["entry.js"])
    .replace(/import \{ WorkerEntrypoint \}.*\n/, "class WorkerEntrypoint {}\n")
    .replace("./ci.js", url(String(modules["ci.js"])));

  const { default: Worker }: { default: new () => Entry } = await import(
    /* @vite-ignore */ url(entry)
  );

  const said: Array<string> = [];

  const runner: Runner["runner"] = async ({ name }) => {
    said.push(`run ${name}`);

    return { runner };
  };

  await new Worker().run(
    { repository: "shop", branch: "main", defaultBranch: "main", sha: "a", preview: false, event },
    asked,
    {
      listed: async () => undefined,
      begin: async () => ({ runner }),
      passed: async (name: string) => void said.push(`passed ${name}`),
      reused: async (name: string) => void said.push(`reused ${name}`),
    },
    passed,
  );

  return said;
};

it("skips after a merge only what passed and does the same on each branch", async () => {
  // An action that looks at the branch does not count as passed, so it runs again after the merge.
  expect(await play("push", null, [])).toEqual([
    "run test",
    "passed checks",
    "run publish",
    "run both",
  ]);

  expect(await play("merge", null, ["checks", "both", "deploy"])).toEqual([
    "reused checks",
    "run publish",
    "run both",
    "run ship",
  ]);

  // What a person asks for always runs.
  expect(await play("manual", "checks", ["checks"])).toEqual(["run test", "passed checks"]);

  expect(sameEverywhere({ name: "a", command: "npm test" })).toBe(true);
  expect(sameEverywhere({ name: "a", command: "npm publish", deploy: true })).toBe(false);
  expect(sameEverywhere({ name: "a", command: 'test "$FARSTEP_BRANCH" = main' })).toBe(false);
});
