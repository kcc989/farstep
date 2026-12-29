import * as Cloudflare from "@alchemy.run/cloudflare";
import type { CiSandbox } from "./ci/worker.ts";
import * as CodeRepo from "./lib/CodeRepo.ts";
import { SANDBOX_IMAGE } from "./lib/DeployConfig.ts";
import { PipelineWorkspaces } from "./Storage.ts";

/**
 * Where pipelines run: Cloudflare's CI SDK (a Workflow and one sandbox for each
 * step) in a Worker of its own. No route leads to it; the Api calls it through a
 * binding. The Api is bound back by reference, for the network of the sandboxes
 * and for the steps' results.
 */
export const CiWorker = Cloudflare.Worker("Ci", {
  main: `${import.meta.dirname}/ci/worker.ts`,
  workersDev: false,
  env: {
    API: Cloudflare.Worker.ref("Api"),
    ARTIFACTS: CodeRepo.Namespace,
    BACKUP_BUCKET: PipelineWorkspaces,
    CI_WORKFLOW: Cloudflare.Workflow("Pipelines", { className: "PipelineWorkflow" }),
    // The code of a repository's CI file runs in here, with nothing bound to it.
    LOADER: Cloudflare.WorkerLoader(),
    SANDBOX: Cloudflare.Container<CiSandbox>("CiSandbox", {
      className: "CiSandbox",
      image: SANDBOX_IMAGE,
      // Half a processor (standard-1) made each check and each copy of the files several times
      // slower. A step ends sooner on this size, and only the time it runs costs money.
      instanceType: "standard-4",
    }),
  },
});
