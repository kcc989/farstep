import * as Cloudflare from "@alchemy.run/cloudflare";
import type { WorkerReport } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FAST_MODEL, type RunModel } from "./AutoMode.ts";

/**
 * System One: small models on Workers AI that decide in about 0.2 s what an agent's turn decides
 * otherwise. Clef 2 routes a message of the project chat and reads how a turn ended. Clairic reads
 * the test counts. Each answers only when it is sure: null leaves the decision as it was. A
 * person can turn each part off. See docs/system-one.md.
 */

/** No gateway logs: the text of a turn is kept nowhere else. */
export const Gateway = Cloudflare.AI.Gateway("SystemOne", { collectLogs: false });

export const AiBinding = Cloudflare.AI.QueryGateway(Gateway);

export type Ai = Effect.Success<typeof AiBinding>;

const READING_MODEL = "@cf/cloudflare/clairic";

/** The person waits for the route. A slower answer is worth less than the agent's own. */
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

/* ---------- a message of the project chat ---------- */

export interface ThreadBrief {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly summary: string;
}

export interface Said {
  readonly from: "person" | "project chat";
  readonly text: string;
}

/** Where a message goes with no turn of the project chat. */
export const Route = Schema.Union([
  Schema.Struct({ action: Schema.Literal("new"), threadId: Schema.Null }),
  Schema.Struct({ action: Schema.Literals(["followup", "ask"]), threadId: Schema.String }),
]);

export type Route = typeof Route.Type;

const NO_THREAD = "none";

const THREADS = 100;

const RouteAnswer = Schema.Struct({
  answers: Schema.Struct({
    change: Likely,
    question: Likely,
    several: Likely,
    whole: Likely,
    unclear: Likely,
    chat: Likely,
    fresh: Likely,
    thread: Schema.Struct({ choice: Schema.String, confidence: Schema.Number }),
  }),
});

const routeQuestions = (open: ReadonlyArray<ThreadBrief>) => ({
  change: asks(
    "Does `message` tell the team to do or change something: build, fix, add, move, check, use or stop something? A question, thanks, a remark that asks for nothing, or a wish for advice is No.",
  ),
  question: asks(
    "Is `message` only a question, or a wish to know something, with no instruction to change anything?",
  ),
  several: asks(
    "Does `message` hold two or more separate asks, or concern the work of two or more of `threads`?",
  ),
  whole: asks(
    "Is `message` about the project as a whole, all threads, or what waits for the person, and not about the work of one of `threads`?",
  ),
  unclear: asks(
    "Does `message` refer to something that neither it nor `threads` names, so that a reader needs the earlier chat to know what is meant?",
  ),
  chat: asks(
    "Does `message` ask for something that is not work on the product itself: to merge or approve a change, to stop, pause, resume, close or rename a thread, to remember a rule, to do something later, regularly or after something else, to change a setting, to write an issue or a goal, or to use a certain AI model or number of threads?",
  ),
  fresh: asks(
    "Is `message` about work that none of `threads` does, so that it needs a new thread?",
  ),
  thread: {
    type: "choice",
    instructions: "Which one of `threads` does work that `message` is about or changes?",
    criteria: Object.fromEntries([
      [NO_THREAD, "No existing thread fits"],
      ...open.map(({ id, title, state, summary }) => [
        id,
        `${title} (${state}) ${summary}`.slice(0, 400),
      ]),
    ]),
  },
});

/** From the eval (scripts/system-one-eval.ts), where no message above these went wrong. */
const ROUTE_LIMITS = { yes: 0.85, no: 0.25, new: 0.8 };

/** What the answers settle, or null when the project chat has to look. */
export const routed = ({ answers }: typeof RouteAnswer.Type): Route | null => {
  const { chat, change, fresh, question, several, thread, unclear, whole } = answers;
  const { yes, no } = ROUTE_LIMITS;

  if ([several, unclear, chat].some(({ noul }) => noul >= no)) return null;

  if (thread.choice === NO_THREAD)
    return change.noul >= yes && fresh.noul >= ROUTE_LIMITS.new && thread.confidence >= yes
      ? { action: "new", threadId: null }
      : null;

  if (thread.confidence < yes || fresh.noul >= no || whole.noul >= no) return null;

  if (change.noul >= yes && question.noul < no)
    return { action: "followup", threadId: thread.choice };

  return question.noul >= yes && change.noul < no
    ? { action: "ask", threadId: thread.choice }
    : null;
};

/** Where a person's message goes, or null when the project chat decides. Never fails. */
export const route = <R>(
  run: RunModel<R>,
  message: string,
  threads: ReadonlyArray<ThreadBrief>,
  before: ReadonlyArray<Said>,
) =>
  Effect.gen(function* () {
    const open = threads.filter(({ state }) => state !== "Resolved").slice(0, THREADS);

    const answer = yield* tried(
      run,
      FAST_MODEL,
      {
        model: "clef-2",
        state: {
          earlier_messages: before.map(({ from, text }) => ({ from, text: text.slice(0, 1000) })),
          threads: open.map(({ id, title, state, summary }) => ({ id, title, state, summary })),
          message,
        },
        questions: routeQuestions(open),
      },
      RouteAnswer,
    );

    return answer === null ? null : routed(answer);
  });

/* ---------- the end of a worker's turn ---------- */

/** What the small models read in the last message of a turn. */
export type Result = Pick<WorkerReport, "outcome" | "testsPassed" | "testsFailed">;

const EndAnswer = Schema.Struct({
  answers: Schema.Struct({ finished: Likely, waits: Likely, gaveUp: Likely, left: Likely }),
});

const END_QUESTIONS = {
  finished: asks(
    "Does `last_message` say that all of the work the person asked for is complete, or fully answer their question?",
  ),
  waits: asks(
    "Does `last_message` need something from the person before the work can be complete: a decision, an answer, a key, access or an approval? An offer of more work is No.",
  ),
  gaveUp: asks(
    "Does `last_message` say that the agent could not do the work, or that its attempt failed and it stopped?",
  ),
  left: asks(
    "Does `last_message` say that a part of the work is not done, not working or not checked yet, or announce a step that the agent still has to take?",
  ),
};

const END_LIMITS = { yes: 0.7, no: 0.3 };

/** How the turn ended, or null when that is not clear. */
export const ended = ({ answers }: typeof EndAnswer.Type): Result["outcome"] | null => {
  const { finished, gaveUp, left, waits } = answers;
  const { yes, no } = END_LIMITS;

  if (finished.noul >= yes && [waits, gaveUp, left].every(({ noul }) => noul < no)) return "done";

  if (waits.noul >= yes && gaveUp.noul < no) return "blocked";

  return gaveUp.noul >= yes && waits.noul < no ? "failed" : null;
};

/* ---------- the verifier's check plan ---------- */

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

const count = Schema.optional(
  Schema.NullOr(Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.Json)) })),
);

const CountAnswer = Schema.Struct({
  answers: Schema.Struct({ testsPassed: count, testsFailed: count }),
});

const numberOf = (answer: typeof count.Type) =>
  Option.getOrNull(Schema.decodeUnknownOption(Schema.Int)(answer?.value));

/** The result of a turn from its last message, or null when it is not clear. Never fails. */
export const result = <R>(run: RunModel<R>, asked: string, last: string) =>
  Effect.gen(function* () {
    if (last.trim() === "") return null;

    const [end, counts] = yield* Effect.all(
      [
        tried(
          run,
          FAST_MODEL,
          {
            model: "clef-2",
            state: { asked: asked.slice(0, 8000), last_message: last.slice(-20_000) },
            questions: END_QUESTIONS,
          },
          EndAnswer,
        ),
        tried(
          run,
          READING_MODEL,
          {
            model: "clairic",
            state: last.slice(-20_000),
            fields: {
              testsPassed: {
                type: "number",
                integer: true,
                nullable: true,
                instructions: "Number of tests that passed in the last run, if the text gives it",
              },
              testsFailed: {
                type: "number",
                integer: true,
                nullable: true,
                instructions: "Number of tests that failed in the last run, if the text gives it",
              },
            },
          },
          CountAnswer,
        ),
      ],
      { concurrency: 2 },
    );

    const outcome = end === null ? null : ended(end);

    return outcome === null
      ? null
      : ({
          outcome,
          testsPassed: numberOf(counts?.answers.testsPassed),
          testsFailed: numberOf(counts?.answers.testsFailed),
        } satisfies Result);
  });
