import * as Cloudflare from "@alchemy.run/cloudflare";
import { fences } from "./Fences.ts";
import { RouteAction, type RouteDecision } from "./Routing.ts";
import type { ShadowRecord } from "@farstep/contract/SystemOne";
import type { WorkerReport } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * System One: Decide (Clef 2) and Extract (Clairic) on Workers AI, through
 * AI Gateway. Each has an LLM baseline on the thread's own credential:
 * the orchestrator's routing block and the worker's report block.
 *
 * A backend is adopted only after it beats the baseline on at least 200
 * labeled real examples, on accuracy and latency, with zero false approvals
 * for auto-approve. Until then it runs in shadow: both answers are recorded
 * for the eval set and the baseline acts. See docs/system-one.md.
 */
export const ADOPTED = { decide: false, extract: false } as const;

export const Gateway = Cloudflare.AI.Gateway("SystemOne", { collectLogs: true });

export const AiBinding = Cloudflare.AI.QueryGateway(Gateway);

export type Ai = Effect.Success<typeof AiBinding>;

export class SystemOneError extends Schema.TaggedError<SystemOneError>()("SystemOneError", {
  message: Schema.String,
}) {}

type ClairicField = {
  readonly type: "text" | "number" | "enum";
  readonly instructions: string;
  readonly enum?: ReadonlyArray<string>;
  readonly nullable?: boolean;
  readonly integer?: boolean;
};

type ClairicInput = {
  readonly model: "clairic";
  readonly state: string;
  readonly fields: Readonly<Record<string, ClairicField>>;
};

type ClefQuestion = {
  readonly type: "choice";
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
};

type ClefInput = {
  readonly model: "clef-2";
  readonly state: { readonly message: string; readonly threads: ReadonlyArray<ThreadBrief> };
  readonly questions: Readonly<Record<string, ClefQuestion>>;
};

const run = (ai: Ai, model: string, input: ClairicInput | ClefInput) =>
  Effect.gen(function* () {
    const binding = yield* ai.raw;
    const id = yield* ai.id;

    return yield* Effect.tryPromise({
      // SAFETY: Workers AI accepts any JSON input for a catalog model; the answer is decoded below.
      try: () =>
        binding.run(model as Parameters<typeof binding.run>[0], input, { gateway: { id } }),
      catch: (cause) => new SystemOneError({ message: String(cause) }),
    });
  });

/* ---------- Extract: the worker report ---------- */

const ReportBlock = Schema.Struct({
  outcome: Schema.Literals(["done", "blocked", "failed"]),
  summary: Schema.optional(Schema.String),
  prUrl: Schema.optional(Schema.NullOr(Schema.String)),
  testsPassed: Schema.optional(Schema.NullOr(Schema.Number)),
  testsFailed: Schema.optional(Schema.NullOr(Schema.Number)),
  failureCause: Schema.optional(Schema.NullOr(Schema.String)),
});

const PR_URL = /https:\/\/github\.com\/[^\s)]+\/pull\/\d+/;

/** The text a worker shows, without its report block. */
export const withoutReportBlock = (text: string) => {
  const block = fences(text, "report")[0];

  return block === undefined
    ? text.trim()
    : `${text.slice(0, block.start)}${text.slice(block.end)}`.trim();
};

/** Baseline: the report block the worker's own model writes at the end of its turn. */
export const baselineReport = (summary: string): WorkerReport => {
  const block = Option.fromNullishOr(fences(summary, "report")[0]?.body).pipe(
    Option.flatMap((json) => Schema.decodeUnknownOption(Schema.fromJsonString(ReportBlock))(json)),
  );

  const prose = withoutReportBlock(summary);

  return Option.match(block, {
    onNone: () => ({
      outcome: "done",
      summary: prose,
      prUrl: PR_URL.exec(prose)?.[0] ?? null,
      branch: null,
      testsPassed: null,
      testsFailed: null,
      failureCause: null,
    }),
    onSome: (value) => ({
      outcome: value.outcome,
      summary: value.summary ?? prose,
      prUrl: value.prUrl ?? PR_URL.exec(prose)?.[0] ?? null,
      branch: null,
      testsPassed: value.testsPassed ?? null,
      testsFailed: value.testsFailed ?? null,
      failureCause: value.failureCause ?? null,
    }),
  });
};

const Answer = Schema.Struct({ value: Schema.optional(Schema.NullOr(Schema.Json)) });

const ClairicResult = Schema.Struct({
  answers: Schema.Record(Schema.String, Answer),
});

const valueOf = (result: typeof ClairicResult.Type, field: string) =>
  result.answers[field]?.value ?? null;

const stringOrNull = (value: Schema.Json | null) =>
  Schema.decodeUnknownOption(Schema.String)(value).pipe(Option.getOrNull);

const numberOrNull = (value: Schema.Json | null) =>
  Schema.decodeUnknownOption(Schema.Number)(value).pipe(Option.getOrNull);

/** Clairic: typed extraction from the turn's final text and transcript tail. */
export const clairicReport = (ai: Ai, summary: string, tail: string) =>
  Effect.gen(function* () {
    const raw = yield* run(ai, "@cf/cloudflare/clairic", {
      model: "clairic",
      state: `${summary}\n\n--- transcript tail ---\n${tail}`.slice(-200_000),
      fields: {
        outcome: {
          type: "enum",
          enum: ["done", "blocked", "failed"],
          nullable: false,
          instructions:
            "Did the coding agent finish its task (done), stop to wait for the owner (blocked), or fail?",
        },
        prUrl: { type: "text", instructions: "URL of the pull request the agent opened" },
        testsPassed: { type: "number", integer: true, instructions: "Number of tests that passed" },
        testsFailed: { type: "number", integer: true, instructions: "Number of tests that failed" },
        failureCause: { type: "text", instructions: "Why the agent failed or is blocked" },
      },
    });

    const result = yield* Schema.decodeUnknownEffect(ClairicResult)(raw).pipe(
      Effect.mapError((error) => new SystemOneError({ message: String(error) })),
    );

    const outcome = Schema.decodeUnknownOption(Schema.Literals(["done", "blocked", "failed"]))(
      valueOf(result, "outcome"),
    ).pipe(Option.getOrElse(() => "done" as const));

    const report: WorkerReport = {
      outcome,
      summary: withoutReportBlock(summary),
      prUrl: stringOrNull(valueOf(result, "prUrl")),
      branch: null,
      testsPassed: numberOrNull(valueOf(result, "testsPassed")),
      testsFailed: numberOrNull(valueOf(result, "testsFailed")),
      failureCause: stringOrNull(valueOf(result, "failureCause")),
    };

    return report;
  });

export { ShadowRecord } from "@farstep/contract/SystemOne";

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = Date.now();
    const result = yield* Effect.result(effect);

    return { result, ms: Date.now() - start };
  });

/** The report that acts, plus the shadow record of the other path. */
export const extractReport = (ai: Ai, input: { summary: string; tail: string }) =>
  Effect.gen(function* () {
    const baseline = baselineReport(input.summary);
    const { result, ms } = yield* timed(clairicReport(ai, input.summary, input.tail));

    const shadow: ShadowRecord = {
      kind: "extract",
      at: Date.now(),
      input: input.summary.slice(-8000),
      baseline,
      systemOne: Result.isSuccess(result) ? result.success : null,
      systemOneError: Result.isFailure(result) ? result.failure.message : null,
      systemOneMs: ms,
      adopted: ADOPTED.extract,
      label: null,
    };

    const report = ADOPTED.extract && Result.isSuccess(result) ? { ...result.success } : baseline;

    return { report, shadow };
  });

/* ---------- Decide: orchestrator routing ---------- */

export {
  MESSAGE_LIMIT,
  RouteAction,
  RouteDecision,
  parseMessageBlocks,
  parseRouteBlocks,
  withoutMessageBlocks,
  withoutRouteBlock,
} from "./Routing.ts";

export interface ThreadBrief {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly summary: string;
}

const ChoiceAnswer = Schema.Struct({ choice: Schema.String, confidence: Schema.Number });

const ClefResult = Schema.Struct({
  answers: Schema.Struct({
    action: ChoiceAnswer,
    target: Schema.optional(ChoiceAnswer),
  }),
});

/** Clef 2: route one owner message, given the open threads. */
export const clefRoute = (ai: Ai, message: string, threads: ReadonlyArray<ThreadBrief>) =>
  Effect.gen(function* () {
    const open = threads.filter((thread) => thread.state !== "Resolved").slice(0, 200);

    const targets = Object.fromEntries([
      ["none", "No existing thread fits"],
      ...open.map((thread) => [
        thread.id,
        `${thread.title} (${thread.state}) ${thread.summary}`.slice(0, 400),
      ]),
    ]);

    const raw = yield* run(ai, "@cf/cloudflare/clef-2", {
      model: "clef-2",
      state: { message, threads: open },
      questions: {
        action: {
          type: "choice",
          instructions: "How should the project's orchestrator handle the owner's message?",
          criteria: {
            new: "Start a new worker thread: the message asks for new work in the code",
            followup:
              "Send it to an existing worker thread: it continues or changes that thread's work",
            answer:
              "Answer directly: a question about the project or its threads, with no code work",
          },
        },
        target: {
          type: "choice",
          instructions: "If the message continues an existing thread, which thread?",
          criteria: targets,
        },
      },
    });

    const result = yield* Schema.decodeUnknownEffect(ClefResult)(raw).pipe(
      Effect.mapError((error) => new SystemOneError({ message: String(error) })),
    );

    const action = Schema.decodeUnknownOption(RouteAction)(result.answers.action.choice).pipe(
      Option.getOrElse(() => "answer" as const),
    );

    const target = result.answers.target?.choice ?? "none";

    const decision: RouteDecision = {
      action,
      threadId: action === "followup" && target !== "none" ? target : null,
      title: null,
      task: null,
      confidence: result.answers.action.confidence,
    };

    return decision;
  });

/** Run Clef 2 in shadow next to the orchestrator's own decision. */
export const shadowRoute = (
  ai: Ai,
  message: string,
  threads: ReadonlyArray<ThreadBrief>,
  baseline: RouteDecision,
) =>
  Effect.gen(function* () {
    const { result, ms } = yield* timed(clefRoute(ai, message, threads));

    const shadow: ShadowRecord = {
      kind: "decide",
      at: Date.now(),
      input: JSON.stringify({ message, threads }).slice(0, 8000),
      baseline,
      systemOne: Result.isSuccess(result) ? result.success : null,
      systemOneError: Result.isFailure(result) ? result.failure.message : null,
      systemOneMs: ms,
      adopted: ADOPTED.decide,
      label: null,
    };

    return shadow;
  });
