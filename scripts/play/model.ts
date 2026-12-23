/** The model that plays Farstep (scripts/play.ts): DeepSeek on OpenRouter, or on Workers AI. */
import * as Schema from "effect/Schema";

const openRouterKey = process.env["OPENROUTER_API_KEY"] ?? "";
const cloudflare = `https://api.cloudflare.com/client/v4/accounts/${process.env["CLOUDFLARE_ACCOUNT_ID"] ?? ""}/ai/v1`;

/** Without an OpenRouter key the same model runs on Workers AI, with the token of the deploy. */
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

const MODEL = process.env["FARSTEP_PLAY_MODEL"] ?? BACKEND.model;

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly properties: Readonly<Record<string, Schema.Json>>;
  readonly required: ReadonlyArray<string>;
}

export interface Call {
  readonly id: string;
  readonly name: string;
  readonly input: string;
}

type Part =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } };

export type Message =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string | ReadonlyArray<Part> }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly tool_calls: ReadonlyArray<{
        readonly id: string;
        readonly type: "function";
        readonly function: { readonly name: string; readonly arguments: string };
      }>;
    }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string };

const Reply = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({
        content: Schema.optional(Schema.NullOr(Schema.String)),
        tool_calls: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                id: Schema.String,
                function: Schema.Struct({ name: Schema.String, arguments: Schema.String }),
              }),
            ),
          ),
        ),
      }),
    }),
  ),
  usage: Schema.optional(Schema.Struct({ cost: Schema.optional(Schema.Number) })),
});

const decodeReply = Schema.decodeUnknownSync(Reply);

/** US dollars that OpenRouter charged in this process. Workers AI does not say its price. */
export const spent = { usd: 0, calls: 0 };

/** One turn: the words of the model and the first tool it calls, if it calls one. */
export const ask = async (
  messages: ReadonlyArray<Message>,
  tools: ReadonlyArray<Tool>,
  /** It must call the one tool there is. */
  must = false,
): Promise<{ readonly text: string; readonly call: Call | null }> => {
  const body = JSON.stringify({
    model: MODEL,
    messages,
    max_tokens: 4000,
    temperature: 0.2,
    tool_choice: must ? "required" : "auto",
    tools: tools.map(({ name, description, properties, required }) => ({
      type: "function",
      function: { name, description, parameters: { type: "object", properties, required } },
    })),
  });

  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(BACKEND.url, {
        method: "POST",
        headers: { authorization: `Bearer ${BACKEND.key}`, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(60_000),
      });

      const text = await response.text();

      if (!response.ok) throw new Error(`The model answered ${response.status}: ${text}`);

      const reply = decodeReply(JSON.parse(text));
      const message = reply.choices[0]?.message;
      const call = message?.tool_calls?.[0];

      spent.usd += reply.usage?.cost ?? 0;
      spent.calls += 1;

      return {
        text: message?.content ?? "",
        call:
          call === undefined
            ? null
            : { id: call.id, name: call.function.name, input: call.function.arguments },
      };
    } catch (error) {
      // A refused key or an empty account does not get better with time.
      if (attempt === 5 || /answered 40[0-4]/.test(String(error))) throw error;

      await Bun.sleep(attempt * 4000);
    }
  }
};
