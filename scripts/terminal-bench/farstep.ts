/**
 * Farstep on one task of Terminal-Bench: `bun scripts/terminal-bench/farstep.ts <claude|own>
 * <container> <folder in it> <out dir> <file with the task>`. `agents.py` starts it.
 *
 * As in production, Farstep runs outside the task's container and sends its commands there. The
 * adapters, container scripts, prompts and tools are Farstep's own; what stands in for its server is
 * in `../native-eval/stand-ins.ts`. The owner writes to a thread, so no project chat takes part.
 *
 * It must run in a mount namespace where /opt/farstep and /var/farstep are the folders that the
 * container has at these paths too.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { DEFAULT_CONTROLS } from "@farstep/contract/Controls";
import * as Effect from "effect/Effect";
import {
  piAdapter,
  type PiEntryId,
  type PiHost,
  type StoppedAnswer,
} from "../../packages/server/src/adapter/Pi.ts";
import type { MovedCommand } from "../../packages/server/src/adapter/PiCommands.ts";
import { AccessGrant } from "../../packages/server/src/lib/Secrets.ts";
import { run, storageOf } from "../agent-check/agents.ts";
import { type Box, openFarstep, type PiDeps } from "../native-eval/stand-ins.ts";
import { CONTROLS, MODEL } from "./setup.ts";

const [agent = "", container = "", dir = "", out = "", task = ""] = process.argv.slice(2);
const address = process.env["TB_ADDRESS"] ?? "";
const meter = process.env["TB_METER"] ?? "";

const box: Box = {
  address,
  argv: (script, env) => [
    "docker",
    "exec",
    ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
    container,
    "sh",
    "-c",
    // The image's own PATH stays: a task's tools are on it.
    `export PATH=/opt/farstep/bin:/opt/tb/bin:"$PATH"; ${script}`,
  ],
};

const pi = ({ sh, servers, list, call }: PiDeps) => {
  const cursors = new Map<string, PiEntryId | null>();
  let stopped: StoppedAnswer | undefined;
  let moved: ReadonlyArray<MovedCommand> = [];

  const host: PiHost = {
    readsCode: false,
    conversations: { get: () => Effect.succeed(undefined), put: () => Effect.void },
    earlier: () => Effect.succeed(""),
    cursor: {
      get: (turn) => Effect.sync(() => cursors.get(turn)),
      put: (turn, entry) => Effect.sync(() => void cursors.set(turn, entry)),
    },
    stopped: {
      get: Effect.sync(() => stopped),
      put: (answer) =>
        Effect.sync(() => {
          stopped = answer ?? undefined;
        }),
    },
    moved: {
      get: Effect.sync(() => moved),
      put: (commands) =>
        Effect.sync(() => {
          moved = commands;
        }),
    },
    storage: storageOf(),
    grant: Effect.succeed(AccessGrant.cases.ApiKey.make({ key: "x" })),
    code: () => Effect.succeed(null),
    sh: (script) => sh(script),
    gate: () => Effect.succeed({ ok: true }),
    threadId: "thr_task",
    hooks: [],
    agents: [],
    mcp: {
      servers,
      list: (server) => Effect.promise(() => list(server)),
      call: (server, tool, args) => Effect.promise(() => call(server, tool.name, args)),
      resources: Effect.succeed(""),
      read: () => Effect.succeed(""),
      expand: (text) => Effect.succeed(text),
    },
    sandbox: new CodemodeSandbox({}),
    web: { search: () => Effect.succeed(""), fetch: () => Effect.succeed("") },
    runPromise: run,
    readFile: () => Effect.succeed(null),
  };

  return piAdapter("anthropic-key", host);
};

const real = globalThis.fetch;

// The agent's own calls to the model go to the meter. The container's go there by their address.
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);

    return url.hostname === "api.anthropic.com"
      ? real(`${meter}${url.pathname}`, init)
      : real(input, init);
  },
  { preconnect: real.preconnect },
);

const farstep = await openFarstep({
  side: "worker",
  tree: new URL("../..", import.meta.url).pathname,
  dir,
  out,
  env: {
    IS_SANDBOX: "1",
    LANG: "C.UTF-8",
    ANTHROPIC_BASE_URL: meter,
    ANTHROPIC_API_KEY: "x",
    ENABLE_TOOL_SEARCH: "true",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  },
  model: MODEL,
  slug: null,
  box,
  controls: { ...DEFAULT_CONTROLS, ...CONTROLS },
  pi: agent === "own" ? pi : undefined,
});

const answer = await farstep.ask(readFileSync(task, "utf8"));

writeFileSync(`${out}/answer.json`, JSON.stringify(answer, null, 2));

await farstep.end();

// The stand-ins and an open CLI would keep the process.
process.exit(answer.text.startsWith("ERROR") ? 1 : 0);
