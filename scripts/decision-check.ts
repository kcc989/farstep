#!/usr/bin/env bun
/**
 * Does a real model still know a decision after 500 events? It must not without memory and
 * `search_history`, and it must with them (docs/architecture.md, "Context"). By hand only: it
 * costs less than $1. CI plays the same with a scripted model (decision-check/play.test.ts).
 *
 *   ANTHROPIC_API_KEY=... bun scripts/decision-check.ts [--model claude-sonnet-5-6]
 */
import * as Schema from "effect/Schema";
import { type Model, play } from "./decision-check/play.ts";

const at = process.argv.indexOf("--model");
const CHAT = at < 0 ? "claude-sonnet-5-6" : (process.argv[at + 1] ?? "");

/** As `ChatTitle.TITLE_MODELS`: what saves before a cut on an Anthropic key. */
const SMALL = "claude-haiku-5-5";

const Block = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    text: Schema.optional(Schema.String),
    id: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    input: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  }),
  // A thinking block goes back as it came.
  [Schema.Record(Schema.String, Schema.Json)],
);

const Reply = Schema.Struct({
  stop_reason: Schema.NullOr(Schema.String),
  content: Schema.Array(Block),
  usage: Schema.Struct({ input_tokens: Schema.Number, output_tokens: Schema.Number }),
});

const used = new Map<string, { input: number; output: number }>();

const ask = async (model: string, body: Readonly<Record<string, Schema.Json>>) => {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "x-api-key": process.env["ANTHROPIC_API_KEY"] ?? "",
    },
    body: JSON.stringify({ model, ...body }),
  });

  if (!response.ok) throw new Error(`${model}: ${response.status} ${await response.text()}`);

  const reply = Schema.decodeUnknownSync(Reply)(await response.json());
  const { input, output } = used.get(model) ?? { input: 0, output: 0 };

  used.set(model, {
    input: input + reply.usage.input_tokens,
    output: output + reply.usage.output_tokens,
  });

  return reply;
};

const textOf = ({ content }: typeof Reply.Type) => content.map(({ text = "" }) => text).join("");

const real: Model = {
  save: async ({ maxTokens, system, user }) =>
    textOf(
      await ask(SMALL, {
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: user }],
      }),
    ),
  answer: async (system, message, tools, call) => {
    const messages: Array<Schema.Json> = [{ role: "user", content: message }];

    for (let step = 0; step < 6; step += 1) {
      const reply = await ask(CHAT, {
        max_tokens: 2_000,
        system,
        messages,
        tools: tools.map(({ description, inputSchema, name }) => ({
          name,
          description,
          input_schema: Schema.decodeUnknownSync(Schema.Json)(inputSchema),
        })),
      });

      if (reply.stop_reason !== "tool_use") return textOf(reply);

      const results: Array<Schema.Json> = [];

      for (const { id = "", input = {}, name = "", type } of reply.content) {
        if (type !== "tool_use") continue;

        console.log(`    ${name} ${JSON.stringify(input)}`);
        results.push({ type: "tool_result", tool_use_id: id, content: await call(name, input) });
      }

      messages.push(
        { role: "assistant", content: Schema.decodeUnknownSync(Schema.Json)(reply.content) },
        { role: "user", content: results },
      );
    }

    return "";
  },
};

const CASES = [
  { memory: false, search: false, right: false },
  { memory: true, search: false, right: true },
  { memory: false, search: true, right: true },
  { memory: true, search: true, right: true },
];

let failed = 0;

for (const { memory, right, search } of CASES) {
  const played = await play(real, { memory, search });
  const ok = played.right === right;

  if (!ok) failed += 1;

  console.log(
    `${ok ? "ok  " : "FAIL"} memory ${memory ? "on " : "off"} search ${search ? "on " : "off"} ${played.events} events, cut after event ${played.cut.after}: ${played.answer.replaceAll("\n", " ")}`,
  );
}

for (const [model, { input, output }] of used)
  console.log(`${model}: ${input} tokens in, ${output} out`);

process.exit(failed === 0 ? 0 : 1);
