/** All checks on one agent: `bun one.ts <agent> <folder of its CLI> <result file>` (`../agent-check.ts`). */
import { writeFileSync } from "node:fs";
import { AGENTS, chat, serve } from "./agents.ts";
import { CHECKS } from "./checks.ts";
import { make } from "./model.ts";

const [asked = "", cli = "", out = "", only = ""] = process.argv.slice(2);
const agent = AGENTS.find((name) => name === asked);

if (agent === undefined) throw new Error(`no agent ${asked}`);

const model = make();
let current = await chat(agent, cli);

serve(model, () => current.approvals);

// Pi asks its providers from this process. Their addresses go to the stand-in, and this process
// has no other network.
const real = globalThis.fetch;

globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);

    return real(`http://127.0.0.1${url.pathname}${url.search}`, init);
  },
  { preconnect: real.preconnect },
);

// ChatGPT then answers over HTTP. Its other way is a WebSocket, which the stand-in does not have.
Reflect.deleteProperty(globalThis, "WebSocket");

const results: Record<string, string | null> = {};

for (const check of CHECKS) {
  if (only !== "" && check.id !== only) continue;

  if (check.only?.includes(agent) === false) continue;

  current = await chat(agent, cli);

  try {
    results[check.id] = await check.play({ model, chat: current });
  } catch (error) {
    results[check.id] = `failed: ${String(error)}`;
  }

  console.log(agent, check.id, results[check.id] ?? "ok");
}

writeFileSync(out, JSON.stringify(results));

// The server and an agent that a check left open would keep the process.
process.exit(0);
