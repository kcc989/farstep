import { transform } from "sucrase";

/**
 * The code of a repository's CI file, made into a Worker that is loaded at run
 * time. The file is anyone's code, so that Worker has no network, no binding and
 * a CPU limit. The one thing it can do is to call `runner` on what it was given.
 */

/** CPU time of the file itself, not of the steps it starts. An endless loop ends here. */
const CPU_MS = 5000;

const ENTRY = `import { WorkerEntrypoint } from "cloudflare:workers";
import build from "./ci.js";

const wrap = (remote) => Object.freeze({ runner: async (options) => wrap(await remote.runner(options)) });

export default class extends WorkerEntrypoint {
  async run(facts, remote) {
    if (typeof build !== "function") throw new Error("the file must export a default function");
    await build(Object.freeze({ ...facts, ...wrap(remote) }));
  }
}
`;

/** Take the types out. Throws a SyntaxError that names the line when the file cannot be read. */
export const compile = (source: string) =>
  transform(source, { transforms: ["typescript"], disableESTransforms: true }).code;

export const workerOf = (source: string): WorkerLoaderWorkerCode => ({
  compatibilityDate: "2026-12-01",
  mainModule: "entry.js",
  modules: { "entry.js": ENTRY, "ci.js": compile(source) },
  globalOutbound: null,
  limits: { cpuMs: CPU_MS, subRequests: 200 },
});

/** The same file is the same Worker, so a repository's pipelines share one. */
export const workerName = async (source: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${ENTRY}\n${source}`),
  );

  return `ci-${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};
