/** The server's own code, from the tree that is tested. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { AgentEvent } from "../../packages/server/src/adapter/Adapter.ts";

/** The counts of `lib/RepeatedCalls.ts` that the suite reads. */
interface Repeats {
  readonly episodes: number;
  readonly maxDepth: number;
  readonly ineligible: number;
}

/** That file as the suite uses it: a revision from before it has none. */
interface Detector<State> {
  readonly begin: (runId: string) => State;
  readonly step: (state: State, event: AgentEvent) => State;
  readonly close: (state: State) => Repeats;
}

const detectorOf = async (file: string) => {
  if (!existsSync(file)) return null;

  // SAFETY: the file has these three functions since its first version, and a call of a missing
  // one fails the run. Its state is only handed back to it.
  const { begin, close, step } = (await import(file)) as Detector<never>;

  return (events: ReadonlyArray<AgentEvent>) => close(events.reduce(step, begin("run")));
};

export const load = async (tree: string) => {
  const at = (file: string) => import(join(tree, "packages/server/src", file));

  // SAFETY: the tree is this repository at another commit, and the functions that the suite uses
  // have the same form there. One that is missing fails the run, so it is never a wrong pass.
  const [
    AutoFix,
    Cli,
    GitHubCi,
    MergeWords,
    ProjectMcp,
    Recent,
    Report,
    Routing,
    Runs,
    Secrets,
    Source,
    Thread,
  ] = (await Promise.all([
    at("lib/AutoFix.ts"),
    at("adapter/Cli.ts"),
    at("lib/GitHubCi.ts"),
    at("lib/MergeWords.ts"),
    at("lib/ProjectMcp.ts"),
    at("lib/Recent.ts"),
    at("lib/Report.ts"),
    at("lib/Routing.ts"),
    at("lib/Runs.ts"),
    at("lib/Secrets.ts"),
    at("lib/Source.ts"),
    at("Thread.ts"),
  ])) as [
    typeof import("../../packages/server/src/lib/AutoFix.ts"),
    typeof import("../../packages/server/src/adapter/Cli.ts"),
    typeof import("../../packages/server/src/lib/GitHubCi.ts"),
    typeof import("../../packages/server/src/lib/MergeWords.ts"),
    typeof import("../../packages/server/src/lib/ProjectMcp.ts"),
    typeof import("../../packages/server/src/lib/Recent.ts"),
    typeof import("../../packages/server/src/lib/Report.ts"),
    typeof import("../../packages/server/src/lib/Routing.ts"),
    typeof import("../../packages/server/src/lib/Runs.ts"),
    typeof import("../../packages/server/src/lib/Secrets.ts"),
    typeof import("../../packages/server/src/lib/Source.ts"),
    typeof import("../../packages/server/src/Thread.ts"),
  ];

  return {
    repeatsIn: await detectorOf(join(tree, "packages/server/src/lib/RepeatedCalls.ts")),
    AutoFix,
    Cli,
    GitHubCi,
    MergeWords,
    ProjectMcp,
    Recent,
    Report,
    Routing,
    Runs,
    Secrets,
    Source,
    Thread,
  };
};

export type Server = Awaited<ReturnType<typeof load>>;

export const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  // SAFETY: the runtime context is for calls to Cloudflare, and nothing here makes one.
  Effect.runPromise(effect as Effect.Effect<A, E>);
