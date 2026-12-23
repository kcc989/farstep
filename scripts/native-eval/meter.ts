/**
 * Stands between Claude Code and the model: counts what each run uses and stops all of them at the
 * limit. `bun scripts/native-eval/meter.ts <log.jsonl> <limit in USD>`; a run's address is
 * `http://127.0.0.1:8940/r/<run>`.
 *
 * EVAL_UPSTREAM is an Anthropic-style address up to `/v1`, EVAL_KEY its key, and EVAL_MODEL the
 * model's name there. With EVAL_UPSTREAM=fake it answers by itself, to try the test at no cost.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type * as Schema from "effect/Schema";

const [log = "", limit = "0"] = process.argv.slice(2);
const upstream = process.env["EVAL_UPSTREAM"] ?? "fake";

/** USD for a million tokens of Claude Sonnet 5.6 (openrouter.ai, 2026-12-23). */
const PRICE = { input: 2, write: 2.5, read: 0.1, output: 10 };

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

const costOf = (usage: Usage) =>
  ((usage.input_tokens ?? 0) * PRICE.input +
    (usage.cache_creation_input_tokens ?? 0) * PRICE.write +
    (usage.cache_read_input_tokens ?? 0) * PRICE.read +
    (usage.output_tokens ?? 0) * PRICE.output) /
  1_000_000;

let spent = existsSync(log)
  ? readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .reduce((sum, line) => sum + Number(JSON.parse(line).usd), 0)
  : 0;

/** The usage in a stream or in a whole answer: the later numbers of a field win. */
const usageIn = (text: string): Usage => {
  const usage: Usage = {};

  for (const name of [
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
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
  hostname: "127.0.0.1",
  port: Number(process.env["EVAL_PORT"] ?? 8940),
  idleTimeout: 255,
  fetch: async (request) => {
    const url = new URL(request.url);

    if (url.pathname === "/spent") return Response.json({ spent, limit: Number(limit) });

    const [, run = "", path = ""] = /^\/r\/([^/]+)\/v1\/(.*)$/.exec(url.pathname) ?? [];

    if (request.method !== "POST" || path !== "messages")
      return Response.json(
        { type: "error", error: { type: "not_found_error", message: "no" } },
        { status: 404 },
      );

    if (spent >= Number(limit))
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

    if (upstream === "fake")
      return new Response(fakeAnswer(body.model), {
        headers: { "content-type": "text/event-stream" },
      });

    const headers = new Headers({
      "content-type": "application/json",
      authorization: `Bearer ${process.env["EVAL_KEY"] ?? "x"}`,
    });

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
      const usd = answer.ok ? costOf(usage) : 0;

      spent += usd;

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
