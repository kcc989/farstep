import { DEPLOY_ACTION, PREVIEW_ONLY } from "@farstep/contract/Checks";
import { transform } from "sucrase";

/**
 * The code of a repository's CI file, made into a Worker that is loaded at run
 * time. The file is anyone's code, so that Worker has no network, no binding and
 * a CPU limit. The one thing it can do is to call `runner` on what it was given.
 */

/** CPU time of the file itself, not of the steps it starts. An endless loop ends here. */
const CPU_MS = 5000;

const ENTRY = `import { WorkerEntrypoint } from "cloudflare:workers";
import file from "./ci.js";

const wrap = (remote) => Object.freeze({ runner: async (options) => wrap(await remote.runner(options)) });

const actions = () => {
  if (file === null || typeof file !== "object" || Object.keys(file).length === 0)
    throw new Error("the file must export a default function, or an object of actions");

  return Object.entries(file).map(([name, action]) => {
    if (typeof action?.run !== "function") throw new Error(\`the action "\${name}" has no run function\`);

    return { name, on: [action.on ?? []].flat(), run: action.run };
  });
};

export default class extends WorkerEntrypoint {
  async run(facts, asked, pipeline) {
    const call = async (run, name) => run(Object.freeze({ ...facts, ...wrap(await pipeline.begin(name)) }));

    if (typeof file === "function") {
      await pipeline.listed(null);
      return void (await call(file, null));
    }

    const all = actions();
    await pipeline.listed(all.map(({ name, on }) => ({ name, on })));

    const events = facts.event === "merge" ? ["push", "merge"] : ["push"];
    // The deploy of a change is its preview, so it does not wait for the merge.
    const previews = (name) => facts.preview && name === "${DEPLOY_ACTION.name}";

    const picked = all.filter(({ name, on }) =>
      asked === null ? on.some((event) => events.includes(event)) || previews(name)
      : asked === "${PREVIEW_ONLY}" && facts.preview ? previews(name)
      : name === asked);

    if (asked !== null && picked.length === 0 && !facts.preview)
      throw new Error(\`there is no action "\${asked}". It has: \${all.map(({ name }) => name).join(", ")}\`);

    for (const { name, run } of picked) await call(run, name);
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
