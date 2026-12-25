/** The model under test, with all tools of the verifier in one talk. */
import * as Schema from "effect/Schema";

const openRouterKey = process.env["OPENROUTER_API_KEY"] ?? "";
const cloudflare = `https://api.cloudflare.com/client/v4/accounts/${process.env["CLOUDFLARE_ACCOUNT_ID"] ?? ""}/ai/v1`;

/** Workers AI does not say what a call cost: US dollars for a million tokens (new, cached, out). */
const PRICES = new Map<string, readonly [number, number, number]>([
  ["@cf/deepseek-ai/deepseek-v4.1-flash-1214", [0.3, 0.006, 1.2]],
  ["@cf/zai-org/glm-5.3", [1.4, 0.26, 4.4]],
  ["@cf/qwen/qwen3.8-27b", [0.45, 0.05, 3.2]],
]);

const BACKEND =
  openRouterKey === ""
    ? {
        url: `${cloudflare}/chat/completions`,
        key: process.env["CLOUDFLARE_API_TOKEN"] ?? "",
        model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
      }
    : {
        url: "https://openrouter.ai/api/v1/chat/completions",
        key: openRouterKey,
        model: "deepseek/deepseek-v4.1-flash-1214",
      };

export const MODEL = BACKEND.model;

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Schema.Json;
}

const ToolCall = Schema.Struct({
  id: Schema.String,
  function: Schema.Struct({ name: Schema.String, arguments: Schema.String }),
});

export type Message =
  | { readonly role: "system" | "user"; readonly content: string | ReadonlyArray<Schema.Json> }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly reasoning_content?: string;
      /** OpenRouter: the thinking as its model signed it, which must come back as it was. */
      readonly reasoning_details?: ReadonlyArray<Schema.Json> | undefined;
      readonly tool_calls: ReadonlyArray<typeof ToolCall.Type & { readonly type: "function" }>;
    };

const Reply = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({
        content: Schema.optional(Schema.NullOr(Schema.String)),
        reasoning_content: Schema.optional(Schema.NullOr(Schema.String)),
        reasoning: Schema.optional(Schema.NullOr(Schema.String)),
        reasoning_details: Schema.optional(Schema.NullOr(Schema.Array(Schema.Json))),
        tool_calls: Schema.optional(Schema.NullOr(Schema.Array(ToolCall))),
      }),
    }),
  ),
  usage: Schema.Struct({
    prompt_tokens: Schema.Number,
    completion_tokens: Schema.Number,
    prompt_tokens_details: Schema.optional(
      Schema.NullOr(Schema.Struct({ cached_tokens: Schema.optional(Schema.Number) })),
    ),
    cost: Schema.optional(Schema.Number),
  }),
});

const decodeReply = Schema.decodeUnknownSync(Reply);

export const spent = { usd: 0 };

const costOf = (model: string, usage: (typeof Reply.Type)["usage"]) => {
  const [fresh, cached, out] = PRICES.get(model) ?? [0, 0, 0];
  const kept = usage.prompt_tokens_details?.cached_tokens ?? 0;

  return (
    usage.cost ??
    ((usage.prompt_tokens - kept) * fresh + kept * cached + usage.completion_tokens * out) / 1e6
  );
};

export const ask = async (
  model: string,
  messages: ReadonlyArray<Message>,
  tools: ReadonlyArray<Tool>,
  /** Keeps the talk on one machine, which has its start in the cache. */
  session: string,
  { tokens = 8000, seconds = 90 }: { readonly tokens?: number; readonly seconds?: number } = {},
) => {
  const body = JSON.stringify({
    model,
    messages,
    max_tokens: tokens,
    session_id: openRouterKey === "" ? undefined : session,
    // The other vendors on OpenRouter cache by themselves.
    cache_control: model.startsWith("anthropic/") ? { type: "ephemeral" } : undefined,
    reasoning_effort: "medium",
    tools: tools.map(({ name, description, inputSchema }) => ({
      type: "function",
      function: { name, description, parameters: inputSchema },
    })),
  });

  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(BACKEND.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${BACKEND.key}`,
          "content-type": "application/json",
          "x-session-affinity": session,
        },
        body,
        signal: AbortSignal.timeout(seconds * 1000),
      });

      const text = await response.text();

      if (!response.ok) throw new Error(`The model answered ${response.status}: ${text}`);

      const reply = decodeReply(JSON.parse(text));
      const message = reply.choices[0]?.message;
      const usd = costOf(model, reply.usage);

      spent.usd += usd;

      return {
        usd,
        text: message?.content ?? "",
        thinking: message?.reasoning_content ?? message?.reasoning ?? "",
        details: message?.reasoning_details ?? [],
        calls: message?.tool_calls ?? [],
      };
    } catch (error) {
      if (attempt === 9 || /answered 40[0-4]/.test(String(error))) throw error;

      await Bun.sleep(Math.min(attempt, 4) * 4000 + Math.random() * 3000);
    }
  }
};
