import type { Pipeline } from "@farstep/contract/Checks";
import * as Effect from "effect/Effect";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { expect, it } from "vitest";
import { usageIn } from "./AppUsage.ts";
import { call, type Deps } from "./DeployTools.ts";
import * as LiveSites from "./LiveSites.ts";

const SHA = "a".repeat(40);

const FAILED: Pipeline = {
  id: "p2",
  repository: "notes",
  sha: SHA,
  branch: "main",
  trigger: "merge",
  state: "failure",
  steps: [
    {
      name: "deploy / ship",
      kind: "deploy",
      command: "alchemy deploy",
      state: "failure",
      startedAt: 1,
      endedAt: 2,
      exitCode: 1,
    },
  ],
  note: null,
  createdAt: 1,
  startedAt: 1,
  endedAt: 2,
};

const run = <A>(program: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: no part of these tools reads the context when its dependencies are plain values.
  Effect.runPromise(program as Effect.Effect<A>);

const setup = (runs: ReadonlyArray<Pipeline>, words: string | null = null) => {
  const acts: Array<string> = [];

  const deps: Deps = {
    repositories: [{ slug: "notes", defaultBranch: "main" }],
    remotes: [],
    pipelines: () => Effect.succeed(runs),
    log: (_repository, id, step) => Effect.succeed({ text: `log ${id} ${step}`, truncated: false }),
    live: () => Effect.succeed(["https://notes.acme.workers.dev"]),
    place: Effect.succeed({ account: "Acme", on: true }),
    said: (_tool, _input, _wanted, since) =>
      Effect.sync(() => {
        acts.push(`words since ${since}`);

        return words;
      }),
    approve: (_tool, input) =>
      Effect.sync(() => {
        acts.push(`ask ${input}`);

        return { ok: false, message: "Asked." };
      }),
    again: (_repository, last) =>
      Effect.sync(() => {
        acts.push(`again ${last.id}`);

        return last;
      }),
  };

  return {
    acts,
    read: (args: Parameters<typeof call>[2] = {}) => run(call(deps, "deploy_read", args)),
    start: () => run(call(deps, "deploy_start", { reason: "The token has the permission now." })),
  };
};

it("reads the failed step of a deploy to production, and where the project is live", async () => {
  // Of a change, so not a deploy to production.
  const preview: Pipeline = { ...FAILED, id: "p3", branch: "work", preview: true };
  const { read } = setup([preview, FAILED]);
  const list = (await read()).text;

  expect(list).toContain("https://notes.acme.workers.dev");
  expect(list).toContain("p2");
  expect(list).not.toContain("p3");
  expect((await read({ run: "p2" })).text).toContain("log p2 0");
  expect((await read({ run: "p3" })).isError).toBe(true);
});

it("runs only the newest failed deploy again, after the owner's words or a card", async () => {
  const asks = setup([FAILED]);

  expect(await asks.start()).toMatchObject({ isError: true, text: "Asked." });
  expect(asks.acts).toEqual([
    "words since 2",
    `ask {"repository":"notes","run":"p2","commit":"${SHA}"}`,
  ]);

  const said = setup([FAILED], "deploy it again");

  expect((await said.start()).isError).toBe(false);
  expect(said.acts).toEqual(["words since 2", "again p2"]);

  // Checks that somebody started by hand say nothing about the deploy.
  const checks: Pipeline = { ...FAILED, id: "p4", trigger: "manual", state: "success", steps: [] };

  expect((await setup([checks, FAILED], "again").start()).isError).toBe(false);

  for (const state of ["success", "running", "cancelled"] as const) {
    const newer = setup([{ ...FAILED, id: "p5", state, steps: [] }, FAILED], "again");

    expect((await newer.start()).isError).toBe(true);
    expect(newer.acts).toEqual([]);
  }
});

it("gives only addresses that Cloudflare has for the project's own Workers", async () => {
  const answers = new Map<string, unknown>([
    [
      "/domains",
      [
        { hostname: "notes.example", service: "notes", enabled: true },
        { hostname: "old.example", service: "notes", enabled: false },
        { hostname: "other.example", service: "other", enabled: true },
      ],
    ],
    ["/subdomain", { subdomain: "acme" }],
    ["/scripts/notes/subdomain", { enabled: true }],
    ["/scripts/jobs/subdomain", { enabled: false }],
  ]);

  const send = async (url: string) =>
    Response.json({ result: answers.get(url.split("/accounts/acc/workers")[1] ?? "") });

  const live = await Effect.runPromise(
    LiveSites.read("token", "acc", { workers: ["notes", "jobs"] }, send),
  );

  expect(live).toEqual(["https://notes.example", "https://notes.acme.workers.dev"]);
});

/** One number for each Worker, as Workers Logs gives it. */
const row = (alias: string, value: number) => ({
  alias,
  calculation: alias,
  aggregates: ["other", "notes"].map((worker, index) => ({
    count: 1,
    value: value + index,
    groups: [{ key: "$metadata.service", value: worker }],
  })),
});

it("reads the CPU time of the asked Workers", () => {
  const text = JSON.stringify({
    result: { calculations: [row("runs", 10), row("cpuMedian", 3), row("cpuP99", 40)] },
  });

  expect(usageIn(text, ["notes"])).toEqual([
    {
      worker: "notes",
      runs: 11,
      cpuMedian: 4,
      cpuP99: 41,
      cpuMax: null,
      wallMedian: null,
      wallP99: null,
    },
  ]);
  expect(usageIn("<html>", ["notes"])).toBeNull();
});
