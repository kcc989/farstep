import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AdapterError } from "../adapter/Adapter.ts";
import { completeOnce } from "../adapter/Pi.ts";
import type Credential from "../Credential.ts";
import * as ChatTitle from "./ChatTitle.ts";
import type * as SystemOne from "./SystemOne.ts";

/** One short text from a small model, for work that Farstep does beside the agents. */

export interface Prompt {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
}

type Credentials = Effect.Success<typeof Credential>;

/** The Mode A credentials to ask in turn, each with its small model. The thread's own goes first. */
export const candidates = (
  credentials: Credentials,
  ids: ReadonlyArray<string>,
  chosen: string | null,
) =>
  Effect.map(
    Effect.forEach(ids, (id) => credentials.getByName(id).info(), { concurrency: 8 }),
    (infos) =>
      ChatTitle.titleCandidates(
        chosen,
        infos.flatMap((info) => (info === null || info.status === "failed" ? [] : [info])),
      ).flatMap(({ id, provider }) => {
        const model = ChatTitle.TITLE_MODELS[provider];

        return model === undefined ||
          provider === "claude-subscription" ||
          provider === "antigravity-subscription"
          ? []
          : [{ id, provider, model }];
      }),
  );

/**
 * Ask on the owner's own Mode A credentials, each tried in turn. `accept` gives null for an
 * answer that is of no use. Null when none could write it.
 */
export const ask = <A>(
  credentials: Credentials,
  ids: ReadonlyArray<string>,
  chosen: string | null,
  prompt: Prompt,
  accept: (raw: string) => A | null,
) =>
  Effect.gen(function* () {
    for (const credential of yield* candidates(credentials, ids, chosen)) {
      const { model, provider } = credential;

      const grant = credentials
        .getByName(credential.id)
        .access()
        .pipe(
          Effect.mapError(
            () =>
              new AdapterError({
                message: "The credential is not available.",
                retryable: false,
              }),
          ),
        );

      const raw = yield* completeOnce(provider, model, grant, prompt).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`small model: ${provider} failed`, cause).pipe(Effect.as(null)),
        ),
      );

      const answer = raw === null ? null : accept(raw);

      if (answer !== null) return answer;
    }

    return null;
  });

/**
 * Workers AI models for a deployment whose credentials are all subscriptions of a vendor CLI,
 * which cannot write a text for Farstep. More than one, because the catalog retires models.
 */
const WORKERS_AI_MODELS = [
  "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
  "@cf/openai/gpt-oss-120b",
  "@cf/google/gemma-4-26b-a4b-it",
];

/** The two forms of a Workers AI answer: its own, and the one of the OpenAI API. */
const Written = Schema.Union([
  Schema.Struct({ response: Schema.String }),
  Schema.Struct({
    choices: Schema.Array(Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })),
  }),
]);

/** Ask Workers AI in the deployment's own Cloudflare account. */
export const askWorkersAi = <A>(
  ai: SystemOne.Ai,
  prompt: Prompt,
  accept: (raw: string) => A | null,
) =>
  Effect.gen(function* () {
    const binding = yield* ai.raw;
    const id = yield* ai.id;

    const input = {
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      max_tokens: prompt.maxTokens,
    };

    for (const model of WORKERS_AI_MODELS) {
      const raw = yield* Effect.tryPromise(() =>
        // SAFETY: Workers AI accepts any JSON input for a catalog model; the answer is decoded below.
        binding.run(model as Parameters<typeof binding.run>[0], input, { gateway: { id } }),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(`small model: ${model} failed`, cause).pipe(Effect.as(null)),
        ),
      );

      const written = Option.getOrNull(Schema.decodeUnknownOption(Written)(raw));

      const text =
        written === null
          ? null
          : "response" in written
            ? written.response
            : (written.choices[0]?.message.content ?? null);

      const answer = text === null ? null : accept(text);

      if (answer !== null) return answer;
    }

    return null;
  });
