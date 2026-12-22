import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * Where the agents' programs run (code mode): a Worker of its own. A program computes without
 * a pause, and in the Api Worker a busy one would hold up its chat, the Stop button included.
 */
export const ProgramWorker = Cloudflare.Worker("Programs", {
  main: `${import.meta.dirname}/sandbox/worker.ts`,
  workersDev: false,
  // Above the sandbox's own budget (about 10 s), so a busy program fails alone.
  limits: { cpuMs: 60_000 },
  env: { PROGRAMS: Cloudflare.DurableObject("ProgramSandbox") },
});
