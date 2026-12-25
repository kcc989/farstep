/**
 * Stands between Claude Code and the model: counts what each run uses and stops all of them at the
 * limit. `bun scripts/native-eval/meter.ts <log.jsonl> <limit in USD> <socket>`. A run
 * reaches it through its own port (`run.ts`), as `/r/<run>/v1/messages`.
 *
 * EVAL_UPSTREAM is an Anthropic-style address up to `/v1`, EVAL_KEY its key, and EVAL_MODEL the
 * model's name there. With EVAL_UPSTREAM=fake it answers by itself, to try the test at no cost.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type * as Schema from "effect/Schema";

const [log = "", limit = "0", socket = ""] = process.argv.slice(2);
const upstream = process.env["EVAL_UPSTREAM"] ?? "fake";

/** A folder for each request as the model gets it, to see what fills it. */
const bodies = process.env["EVAL_BODIES"];

/** USD for a million tokens of Claude Sonnet 5.6 (platform.claude.com, 2026-12-24). */
const PRICE = { input: 2, write: 2.5, writeHour: 4, read: 0.1, output: 10 };

/** Claude Haiku 5.5, which does small jobs for Claude Code, costs this part of it. */
const SMALL_SHARE = 0.05;

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  /** The part of the line above that stays in the cache for an hour, at a higher price. */
  ephemeral_1h_input_tokens?: number;
}

const costOf = (usage: Usage) =>
  ((usage.input_tokens ?? 0) * PRICE.input +
    (usage.cache_creation_input_tokens ?? 0) * PRICE.write +
    (usage.ephemeral_1h_input_tokens ?? 0) * (PRICE.writeHour - PRICE.write) +
    (usage.cache_read_input_tokens ?? 0) * PRICE.read +
    (usage.output_tokens ?? 0) * PRICE.output) /
  1_000_000;

/** The most that one run may use, in USD. */
const runLimit = Number(process.env["EVAL_RUN_LIMIT"] ?? "Infinity");

const spentBy = new Map<string, number>();
let spent = 0;

const spend = (run: string, usd: number) => {
  spent += usd;
  spentBy.set(run, (spentBy.get(run) ?? 0) + usd);
};

for (const line of existsSync(log) ? readFileSync(log, "utf8").split("\n") : [])
  if (line !== "") {
    const { run, usd } = JSON.parse(line);

    spend(run, Number(usd));
  }

/** The usage in a stream or in a whole answer: the later numbers of a field win. */
const usageIn = (text: string): Usage => {
  const usage: Usage = {};

  for (const name of [
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "ephemeral_1h_input_tokens",
  ] as const) {
    const found = [...text.matchAll(new RegExp(`"${name}":(\\d+)`, "g"))].map((one) =>
      Number(one[1]),
    );

    if (found.length > 0) usage[name] = Math.max(...found);
  }

  return usage;
};

const line = (event: { readonly type: string; readonly [field: string]: Schema.Json }) =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

const fakeAnswer = (model: string) =>
  [
    line({
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    }),
    line({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    line({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }),
    line({ type: "content_block_stop", index: 0 }),
    line({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 1 },
    }),
    line({ type: "message_stop" }),
  ].join("");

Bun.serve({
  unix: socket,
  // The model can think for longer than the 10 seconds that Bun waits by itself. 0 is no limit.
  idleTimeout: 0,
  fetch: async (request) => {
    const url = new URL(request.url);

    if (url.pathname === "/spent") return Response.json({ spent, limit: Number(limit) });

    const [, run = "", path = ""] = /^\/r\/([^/]+)\/v1\/(.*)$/.exec(url.pathname) ?? [];

    if (request.method !== "POST" || path !== "messages")
      return Response.json(
        { type: "error", error: { type: "not_found_error", message: "no" } },
        { status: 404 },
      );

    if (spent >= Number(limit) || (spentBy.get(run) ?? 0) >= runLimit)
      return Response.json(
        {
          type: "error",
          error: { type: "permission_error", message: "The test's budget is used up." },
        },
        { status: 403 },
      );

    const body = JSON.parse(await request.text());
    const from = Date.now();
    const small = !String(body.model).includes("sonnet");

    if (bodies !== undefined)
      writeFileSync(`${bodies}/${run}-${from}.json`, JSON.stringify(body, null, 1));

    if (upstream === "fake")
      return new Response(fakeAnswer(body.model), {
        headers: { "content-type": "text/event-stream" },
      });

    const headers = new Headers({
      "content-type": "application/json",
    });

    const key = process.env["EVAL_KEY"] ?? "x";

    if (new URL(upstream).hostname === "api.anthropic.com") headers.set("x-api-key", key);
    else headers.set("authorization", `Bearer ${key}`);

    for (const name of ["anthropic-version", "anthropic-beta"]) {
      const value = request.headers.get(name);

      if (value !== null) headers.set(name, value);
    }

    const answer = await fetch(`${upstream}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, model: process.env["EVAL_MODEL"] ?? body.model }),
    });

    if (answer.body === null) return answer;

    const [out, own] = answer.body.tee();

    const count = async () => {
      const text = await new Response(own).text();
      const usage = usageIn(text);
      const usd = answer.ok ? costOf(usage) * (small ? SMALL_SHARE : 1) : 0;

      spend(run, usd);

      const record = {
        run,
        at: from,
        ms: Date.now() - from,
        status: answer.status,
        small,
        tools: body.tools?.length ?? 0,
        bytes: JSON.stringify(body).length,
        ...usage,
        usd,
        error: answer.ok ? undefined : text.slice(0, 500),
      };

      appendFileSync(log, `${JSON.stringify(record)}\n`);
    };

    void count();

    return new Response(out, {
      status: answer.status,
      headers: { "content-type": answer.headers.get("content-type") ?? "application/json" },
    });
  },
});

console.log(`meter: ${upstream}, ${spent.toFixed(2)} of ${limit} USD used`);
