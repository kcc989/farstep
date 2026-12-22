import * as Cloudflare from "@alchemy.run/cloudflare";
import type { CiSandbox } from "./ci/worker.ts";
import * as CodeRepo from "./lib/CodeRepo.ts";
import { INSTANCE } from "./lib/Box.ts";
import { PipelineWorkspaces } from "./Storage.ts";

/** Must be the version of the installed `@cloudflare/sandbox`: its server is in the image. */
const SANDBOX_IMAGE = "docker.io/cloudflare/sandbox:0.12.1";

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
      instanceType: INSTANCE,
    }),
  },
});
