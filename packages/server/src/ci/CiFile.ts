import { DEPLOY_ACTION, PREVIEW_ONLY } from "@farstep/contract/Checks";
import { transform } from "sucrase";
import { ACTION_EVENTS } from "../lib/ActionCalls.ts";

/**
 * The code of a repository's CI file, made into a Worker that is loaded at run
 * time. The file is anyone's code, so that Worker has no network, no binding and
 * a CPU limit. For a pipeline, the one thing it can do is to call `runner` on what it was given.
 * For an event of the project, it can only say what it wants (`react`).
 */

/** CPU time of the file itself, not of the steps it starts. An endless loop ends here. */
const CPU_MS = 5000;

const ENTRY = `import { WorkerEntrypoint } from "cloudflare:workers";
import file from "./ci.js";

const wrap = (remote) => Object.freeze({ runner: async (options) => wrap(await remote.runner(options)) });

const PUSHES = ["push", "merge"];
const EVENTS = ${JSON.stringify(ACTION_EVENTS)};

const actions = () => {
  if (file === null || typeof file !== "object" || Object.keys(file).length === 0)
    throw new Error("the file must export a default function, or an object of actions");

  return Object.entries(file).map(([name, action]) => {
    if (typeof action?.run !== "function") throw new Error(\`the action "\${name}" has no run function\`);

    const on = [...new Set([action.on ?? []].flat())];
    const wrong = on.find((event) => !PUSHES.includes(event) && !EVENTS.includes(event));

    if (wrong !== undefined)
      throw new Error(\`the action "\${name}" listens to "\${wrong}", which is no event. The events are: \${[...PUSHES, ...EVENTS].join(", ")}\`);

    const reacts = on.some((event) => EVENTS.includes(event));

    if (reacts && on.some((event) => PUSHES.includes(event)))
      throw new Error(\`the action "\${name}" mixes push or merge with other events. Make two actions of it\`);

    return { name, on, run: action.run, reacts, outside: action.outside === true };
  });
};

export default class extends WorkerEntrypoint {
  listeners() {
    return typeof file === "function" ? [] :
      actions().filter(({ reacts }) => reacts).map(({ name, on, outside }) => ({ name, on, outside }));
  }

  async react(name, happened) {
    const action = actions().find((item) => item.reacts && item.name === name);

    if (action === undefined) throw new Error(\`there is no action "\${name}"\`);

    const calls = [];
    const call = (_tag) => async (options) => void calls.push({ ...options, _tag });

    await action.run(Object.freeze({ ...happened, agent: call("Agent"), check: call("Check"), issue: call("Issue") }));

    return calls;
  }

  async run(facts, asked, pipeline, passed) {
    const call = async (run, name) => run(Object.freeze({ ...facts, ...wrap(await pipeline.begin(name)) }));

    // An action that looks at the branch or the commit can do something else after the merge.
    const watched = async (run, name) => {
      const { repository, ...rest } = facts;
      const ci = { repository, ...wrap(await pipeline.begin(name)) };
      let looked = false;

      for (const [key, value] of Object.entries(rest))
        Object.defineProperty(ci, key, { enumerable: true, get: () => { looked = true; return value; } });

      await run(Object.freeze(ci));
      if (!looked) await pipeline.passed(name);
    };

    if (typeof file === "function") {
      await pipeline.listed(null);
      return void (await call(file, null));
    }

    const all = actions().filter(({ reacts }) => !reacts);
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

    for (const { name, on, run } of picked) {
      if (!on.includes("push") || on.includes("merge")) await call(run, name);
      else if (asked === null && passed.includes(name)) await pipeline.reused(name);
      else await watched(run, name);
    }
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
