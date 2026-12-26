import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FAST_MODEL, type RunModel } from "./AutoMode.ts";

/**
 * System One: a small model on Workers AI that judges the Verifier's check plan while that plan is
 * on trial. It decides nothing (docs/review-agents.md, "The check plan").
 */

/** No gateway logs: the text of a turn is kept nowhere else. */
export const Gateway = Cloudflare.AI.Gateway("SystemOne", { collectLogs: false });

export const AiBinding = Cloudflare.AI.QueryGateway(Gateway);

export type Ai = Effect.Success<typeof AiBinding>;

/** The Verifier waits for it, and only the trial reads the answer. */
const WITHIN = "3 seconds";

export const runOn =
  (ai: Ai): RunModel<RuntimeContext> =>
  (model, input) =>
    Effect.gen(function* () {
      const binding = yield* ai.raw;
      const id = yield* ai.id;

      return yield* Effect.tryPromise(() =>
        // SAFETY: Workers AI accepts any JSON input for a catalog model; the answer is decoded below.
        binding.run(model as Parameters<typeof binding.run>[0], input, { gateway: { id } }),
      );
    });

const tried = <A, R>(
  run: RunModel<R>,
  model: string,
  input: Schema.JsonObject,
  answer: Schema.Codec<A, unknown>,
) =>
  run(model, input).pipe(
    Effect.timeout(WITHIN),
    Effect.flatMap(Schema.decodeUnknownEffect(answer)),
    Effect.catchCause((cause) =>
      Effect.logWarning(`system one: ${model} failed`, cause).pipe(Effect.as(null)),
    ),
  );

/** A yes or no question. The answer says how likely a yes is. */
const asks = (instructions: string) => ({ type: "noul", instructions });

const Likely = Schema.Struct({ noul: Schema.Number });

const ShowsAnswer = Schema.Struct({ answers: Schema.Record(Schema.String, Likely) });

/**
 * For each claim of a check plan, how likely its check shows that the claim is false when it is.
 * One question for each claim: a small model judges one statement better than a whole change. Only
 * the comparison reads it (lib/CheckPlan.ts). Null: no answer. Never fails.
 */
export const shows = <R>(
  run: RunModel<R>,
  claims: ReadonlyArray<{ readonly claim: string; readonly check: string; readonly how: string }>,
) =>
  Effect.gen(function* () {
    const answer = yield* tried(
      run,
      FAST_MODEL,
      {
        model: "clef-2",
        state: {
          claims: claims.map(({ check, claim, how }) => ({
            claim: claim.slice(0, 1000),
            check: `${check}: ${how.slice(0, 1000)}`,
          })),
        },
        questions: Object.fromEntries(
          claims.map((_, index) => [
            `claim${index}`,
            asks(
              `If the \`claim\` of number ${index} in \`claims\` (counted from 0) were false, would its \`check\` show it? A check that looks at something else, or that would look the same, is No.`,
            ),
          ]),
        ),
      },
      ShowsAnswer,
    );

    const likely = claims.flatMap((_, index) => {
      const given = answer?.answers[`claim${index}`];

      return given === undefined ? [] : [given.noul];
    });

    return likely.length === claims.length ? likely : null;
  });
