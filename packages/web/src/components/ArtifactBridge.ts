import {
  type ArtifactDataReply,
  type ArtifactDataRequest,
  ArtifactId,
  type ArtifactToolGrant,
  type ArtifactToolReply,
  type ArtifactToolState,
} from "@farstep/contract/Artifact";
import { ProjectId } from "@farstep/contract/Ids";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Mount, UiSchema } from "effect/ui";
import { ApiClient } from "../client/ApiClient.ts";

/**
 * The app's side of an artifact page's bridge (ARTIFACT_BRIDGE is the page's).
 * The page is untrusted: it says what it wants, and the app adds which
 * artifact it is. The server decides on each tool call; when it answers "ask",
 * the panel shows the owner the question, and the call goes again with their
 * answer.
 */

/** One call that waits for the owner. */
export const ToolQuestion = Schema.Struct({
  callId: Schema.String,
  server: Schema.String,
  tool: Schema.String,
  argsJson: Schema.String,
  /** Set when the page wants to send this to the project chat, not to call a tool. */
  message: Schema.NullOr(Schema.String),
});

export type ToolQuestion = typeof ToolQuestion.Type;

export const BridgeEvent = UiSchema.TaggedEnum({
  Question: { question: ToolQuestion },
  /** The owner allowed the tool from now on, and the server saved it. */
  Allowed: { server: Schema.String, tool: Schema.String },
  /** The page's own code failed. The text comes from the page. */
  Failed: { text: Schema.String },
  /** Esc was pressed in the page. The page can say so by itself: it may only end full screen. */
  Escaped: {},
});

export type BridgeEvent = typeof BridgeEvent.Type;

const PageMessage = Schema.Struct({
  farstep: Schema.Literal(1),
  id: Schema.Number,
  op: Schema.String,
  params: Schema.Json,
});

/** What the page says of its own faults (ArtifactPage.ts). */
const FaultMessage = Schema.Struct({
  farstep: Schema.Literal(1),
  fault: Schema.Struct({ kind: Schema.String, text: Schema.String }),
});

const EscapeMessage = Schema.Struct({
  farstep: Schema.Literal(1),
  key: Schema.Literal("Escape"),
});

const KeyParams = Schema.Struct({ key: Schema.String });

const SetParams = Schema.Struct({ key: Schema.String, json: Schema.String });

const ListParams = Schema.Struct({
  prefix: Schema.optional(Schema.String),
  after: Schema.optional(Schema.NullOr(Schema.String)),
  limit: Schema.optional(Schema.Number),
});

const CallParams = Schema.Struct({
  server: Schema.String,
  tool: Schema.String,
  argsJson: Schema.String,
});

const SendParams = Schema.Struct({ text: Schema.String });

/** The longest message a page may send: the person has to be able to read it. */
const MESSAGE_LIMIT = 4000;

/** The longest arguments one call may have: the owner has to be able to read them. */
const ARGS_LIMIT = 100_000;

/** The name of `farstep.project.send` where a tool has its own. */
const SEND = "project.send";

/** After this many denials of one tool, the page gets no more questions until it is opened again. */
const DENIAL_LIMIT = 3;

/** Why a request failed, as the page's `error.code` and `error.message`. */
class BridgeError extends Schema.TaggedError<BridgeError>()("BridgeError", {
  code: Schema.Literals(["invalid", "refused", "denied", "failed"]),
  message: Schema.String,
}) {}

const failed = (message: string) => new BridgeError({ code: "failed", message });

const parse = (json: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(json).pipe(
    Effect.mapError(() => failed("The answer could not be read.")),
  );

const paramsOf = <S extends Schema.Codec<unknown, unknown>>(schema: S, params: Schema.Json) =>
  Schema.decodeUnknownEffect(schema)(params).pipe(
    Effect.mapError(
      () => new BridgeError({ code: "invalid", message: "The arguments are not right." }),
    ),
  );

interface Target {
  readonly projectId: string;
  readonly artifactId: string;
}

const ids = (target: Target) => ({
  projectId: ProjectId.make(target.projectId),
  artifactId: ArtifactId.make(target.artifactId),
});

const resultOf = (reply: ArtifactToolReply) =>
  reply.status === "done"
    ? parse(reply.resultJson)
    : Effect.fail(new BridgeError({ code: "refused", message: reply.message }));

/** The app's answer to one message of the page. */
type Answer =
  | { readonly id: number; readonly ok: true; readonly value: Schema.Json }
  | {
      readonly id: number;
      readonly ok: false;
      readonly code: BridgeError["code"];
      readonly message: string;
    };

/** The frame's origin is opaque, so "*" is the only target that reaches it. */
const post = (frame: HTMLIFrameElement, answer: Answer) =>
  Effect.sync(() => frame.contentWindow?.postMessage({ farstep: 1, ...answer }, "*"));

/** The server requests the bridge needs. */
export class ArtifactHost extends Context.Service<
  ArtifactHost,
  {
    readonly data: (
      target: Target,
      request: ArtifactDataRequest,
    ) => Effect.Effect<ArtifactDataReply, BridgeError>;
    readonly call: (
      target: Target,
      call: typeof CallParams.Type,
      grant: ArtifactToolGrant,
    ) => Effect.Effect<ArtifactToolReply, BridgeError>;
    /** Sends a message to the project chat, as the person. */
    readonly send: (target: Target, text: string) => Effect.Effect<void, BridgeError>;
    readonly tools: (
      target: Target,
    ) => Effect.Effect<ReadonlyArray<ArtifactToolState>, BridgeError>;
  }
>()("farstep/ArtifactHost") {
  static readonly layer = Layer.effect(
    ArtifactHost,
    Effect.gen(function* () {
      const api = yield* ApiClient;

      const unreachable = Effect.mapError(() => failed("Farstep could not be reached."));

      return {
        data: (target, request) => api.ArtifactData({ ...ids(target), request }).pipe(unreachable),
        call: (target, call, grant) =>
          api.CallArtifactTool({ ...ids(target), ...call, grant }).pipe(unreachable),
        send: (target, text) =>
          api.GetProject({ projectId: ids(target).projectId }).pipe(
            Effect.flatMap((project) =>
              api.SendMessage({
                threadId: project.orchestratorId,
                text,
                requestId: crypto.randomUUID(),
              }),
            ),
            unreachable,
          ),
        tools: (target) =>
          api.GetArtifact({ ...ids(target), version: null }).pipe(
            Effect.map((view) => view.tools),
            unreachable,
          ),
      };
    }),
  );
}

/** Answers the messages of the page in this frame, and reports its questions and its faults. */
export const ArtifactBridge = Mount.makeStream(
  "ArtifactBridge",
  {
    args: {
      projectId: Schema.String,
      artifactId: Schema.String,
      /** The page has the bridge. Another page gets no answers: only its faults are read. */
      bridge: Schema.Boolean,
      /** Goes up when an agent changed the saved data. */
      dataRevision: Schema.Number,
      /** The owner's answer to the last question. */
      answer: Schema.NullOr(
        Schema.Struct({
          callId: Schema.String,
          grant: Schema.Literals(["none", "once", "always"]),
        }),
      ),
    },
  },
  (frame: HTMLIFrameElement, args, changes) =>
    Stream.callback<BridgeEvent, never, ArtifactHost>((queue) =>
      Effect.gen(function* () {
        const host = yield* ArtifactHost;
        const target: Target = { projectId: args.projectId, artifactId: args.artifactId };

        // Changes go one after the other, so the last one the page made is the one that stays.
        const writes = Semaphore.makeUnsafe(1);
        const requests = Semaphore.makeUnsafe(6);
        const questions = Semaphore.makeUnsafe(1);
        const waiting = new Map<string, Deferred.Deferred<ArtifactToolGrant>>();
        const denials = new Map<string, number>();

        const data = (request: ArtifactDataRequest) =>
          host.data(target, request).pipe(
            Effect.flatMap((reply) =>
              reply.ok
                ? parse(reply.json)
                : Effect.fail(new BridgeError({ code: "refused", message: reply.message })),
            ),
            request.op === "set" || request.op === "delete"
              ? Semaphore.withPermit(writes)
              : Semaphore.withPermit(requests),
          );

        const run = (call: typeof CallParams.Type, grant: ArtifactToolGrant) =>
          host.call(target, call, grant).pipe(Semaphore.withPermit(requests));

        /** Shows the person a question and waits for the answer. */
        const question = (asked: Omit<ToolQuestion, "callId">) =>
          Effect.gen(function* () {
            const callId = crypto.randomUUID();
            const answer = yield* Deferred.make<ArtifactToolGrant>();

            waiting.set(callId, answer);
            Queue.offerUnsafe(queue, BridgeEvent.Question({ question: { callId, ...asked } }));

            const grant = yield* Deferred.await(answer);

            waiting.delete(callId);

            return grant;
          });

        /** Send a message of the page to the project chat, if the person agrees to its text. */
        const say = (text: string) =>
          Effect.gen(function* () {
            const denied = denials.get(SEND) ?? 0;

            const refusal = new BridgeError({
              code: "denied",
              message: "The message was not sent.",
            });

            if (denied >= DENIAL_LIMIT) return yield* refusal;

            const grant = yield* question({ server: "", tool: SEND, argsJson: "", message: text });

            if (grant === "none") {
              denials.set(SEND, denied + 1);

              return yield* refusal;
            }

            yield* host.send(target, text);

            return { sent: true };
          }).pipe(Semaphore.withPermit(questions));

        /** Ask the owner about one call, then run it or not. One question at a time. */
        const ask = (call: typeof CallParams.Type) =>
          Effect.gen(function* () {
            const name = `${call.server}/${call.tool}`;

            // The answer to an earlier question can cover this call too.
            const again = yield* run(call, "none");

            if (again.status !== "ask") return yield* resultOf(again);

            const denied = denials.get(name) ?? 0;

            const refusal = new BridgeError({
              code: "denied",
              message: `The owner did not allow ${name}.`,
            });

            if (denied >= DENIAL_LIMIT) return yield* refusal;

            const grant = yield* question({ ...call, message: null });

            if (grant === "none") {
              denials.set(name, denied + 1);

              return yield* refusal;
            }

            const reply = yield* run(call, grant);

            if (grant === "always" && reply.status === "done")
              Queue.offerUnsafe(
                queue,
                BridgeEvent.Allowed({ server: call.server, tool: call.tool }),
              );

            return yield* resultOf(reply);
          }).pipe(Semaphore.withPermit(questions));

        const answerTo = (op: string, params: Schema.Json) =>
          Effect.gen(function* () {
            switch (op) {
              case "data.get":
              case "data.delete": {
                const { key } = yield* paramsOf(KeyParams, params);

                return yield* data({ op: op === "data.get" ? "get" : "delete", key });
              }

              case "data.set":
                return yield* data({ op: "set", ...(yield* paramsOf(SetParams, params)) });
              case "data.list": {
                const list = yield* paramsOf(ListParams, params);

                return yield* data({
                  op: "list",
                  prefix: list.prefix ?? "",
                  after: list.after ?? "",
                  limit: list.limit ?? 0,
                });
              }

              case "project.get":
                return yield* data({ op: "project" });
              case "project.send": {
                const text = (yield* paramsOf(SendParams, params)).text.trim();

                return yield* text === "" || text.length > MESSAGE_LIMIT
                  ? new BridgeError({
                      code: "invalid",
                      message: `A message has 1 to ${MESSAGE_LIMIT} characters.`,
                    })
                  : say(text);
              }

              case "tools.list":
                return (yield* host.tools(target)).map(({ server, tool, state }) => ({
                  server,
                  tool,
                  state,
                }));
              case "tools.call": {
                const call = yield* paramsOf(CallParams, params);

                if (call.argsJson.length > ARGS_LIMIT)
                  return yield* new BridgeError({
                    code: "invalid",
                    message: `The arguments are longer than ${ARGS_LIMIT} characters.`,
                  });

                const reply = yield* run(call, "none");

                return yield* reply.status === "ask" ? ask(call) : resultOf(reply);
              }

              default:
                return yield* new BridgeError({
                  code: "invalid",
                  message: `Farstep has no ${op}.`,
                });
            }
          });

        const faults = Schema.decodeUnknownOption(FaultMessage);
        const escapes = Schema.is(EscapeMessage);

        yield* Stream.fromEventListener<MessageEvent>(window, "message").pipe(
          Stream.filter((event) => event.source === frame.contentWindow),
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (escapes(event.data)) Queue.offerUnsafe(queue, BridgeEvent.Escaped());

              const found = Option.getOrNull(faults(event.data));

              // A file that did not load can be the reader's own network or ad filter.
              if (found?.fault.kind === "script")
                Queue.offerUnsafe(
                  queue,
                  BridgeEvent.Failed({ text: found.fault.text.slice(0, 300) }),
                );
            }),
          ),
          Effect.forkScoped,
        );

        if (!args.bridge) return yield* Effect.never;

        let revision = args.dataRevision;

        /** The page reads its data again, when it listens (`farstep.data.onChange`). */
        const tellChanged = Effect.sync(() =>
          frame.contentWindow?.postMessage({ farstep: 1, event: "data" }, "*"),
        );

        // Another device can have changed the data while this one was out of sight.
        yield* Stream.fromEventListener(window.document, "visibilitychange").pipe(
          Stream.filter(() => window.document.visibilityState === "visible"),
          Stream.runForEach(() => tellChanged),
          Effect.forkScoped,
        );

        yield* changes.pipe(
          Stream.runForEach(({ answer, dataRevision }) => {
            if (dataRevision !== revision) {
              revision = dataRevision;

              return tellChanged;
            }

            const open = answer === null ? undefined : waiting.get(answer.callId);

            return answer === null || open === undefined
              ? Effect.void
              : Deferred.succeed(open, answer.grant);
          }),
          Effect.forkScoped,
        );

        yield* Stream.fromEventListener<MessageEvent>(window, "message").pipe(
          Stream.filter((event) => event.source === frame.contentWindow),
          Stream.runForEach((event) =>
            Option.match(Schema.decodeUnknownOption(PageMessage)(event.data), {
              onNone: () => Effect.void,
              onSome: ({ id, op, params }) =>
                answerTo(op, params).pipe(
                  Effect.matchEffect({
                    onSuccess: (value) => post(frame, { id, ok: true, value }),
                    onFailure: ({ code, message }) => post(frame, { id, ok: false, code, message }),
                  }),
                  Effect.forkScoped,
                ),
            }),
          ),
        );
      }),
    ),
);
