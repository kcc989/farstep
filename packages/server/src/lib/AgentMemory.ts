import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Cloudflare Agent Memory (private beta), the recall layer beside the git files.
 * Finished turns are ingested, and Agent Memory extracts facts, events and
 * instructions itself; `recall` answers a plain-language question from them.
 *
 * It goes over the HTTP API: the Worker upload API does not accept an
 * `agent_memory` binding yet. With no token configured every call is a no-op, so
 * memory falls back to the git files alone.
 */

const API = "https://api.cloudflare.com/client/v4/accounts";

/**
 * The profile of a project. A profile name takes only lowercase letters, digits and inner
 * hyphens, and a project id has an underscore.
 */
export const profileOf = (projectId: string) =>
  `project-${projectId}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 100);

export interface Message {
  readonly role: "user" | "assistant";
  readonly content: string;
}

const Candidate = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  score: Schema.Number,
});

const Recall = Schema.Struct({
  result: Schema.Struct({
    answer: Schema.String,
    count: Schema.Number,
    candidates: Schema.Array(Candidate),
  }),
});

export type RecallResult = typeof Recall.Type.result;

/** Agent Memory caps one message at 32 KB; keep well under it. */
const MESSAGE_LIMIT = 24_000;

/** A recall query is at most 1 KB. */
const QUERY_LIMIT = 1000;

const Env = Schema.Struct({
  FARSTEP_AGENT_MEMORY_TOKEN: Schema.optional(Schema.String),
  FARSTEP_NAME: Schema.optional(Schema.String),
  ALCHEMY_CLOUDFLARE_ACCOUNT_ID: Schema.optional(Schema.String),
  ALCHEMY_STAGE: Schema.optional(Schema.String),
});

type RequestBody =
  | { readonly name: string }
  | {
      readonly sessionId: string;
      readonly messages: ReadonlyArray<Message>;
    }
  | {
      readonly query: string;
      readonly thinkingLevel: "low";
      readonly responseLength: "medium";
    };

export const make = Effect.gen(function* () {
  const env = yield* WorkerEnvironment;

  /** Read at call time: the env is empty at plan time. */
  const config = () => {
    const values = Schema.decodeUnknownOption(Env)(env).pipe(
      Option.getOrElse((): typeof Env.Type => ({})),
    );

    const token = values.FARSTEP_AGENT_MEMORY_TOKEN ?? "";
    const account = values.ALCHEMY_CLOUDFLARE_ACCOUNT_ID ?? "";
    const stage = values.ALCHEMY_STAGE || "dev";

    return token === "" || account === ""
      ? null
      : {
          token,
          base: `${API}/${account}/agent-memory/namespaces`,
          namespace: `${values.FARSTEP_NAME || "farstep"}-${stage}`,
        };
  };

  const call = (path: string, body: RequestBody) =>
    Effect.gen(function* () {
      const settings = config();

      if (settings === null) return null;

      const send = () =>
        fetch(`${settings.base}/${settings.namespace}${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${settings.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });

      let response = yield* Effect.tryPromise(send);

      // The namespace is made on first use.
      if (response.status === 404) {
        yield* Effect.tryPromise(() =>
          fetch(settings.base, {
            method: "POST",
            headers: {
              authorization: `Bearer ${settings.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ name: settings.namespace }),
          }),
        );
        response = yield* Effect.tryPromise(send);
      }

      if (!response.ok) {
        const why = yield* Effect.tryPromise(() => response.text());

        yield* Effect.logWarning(`agent memory: HTTP ${response.status} ${why.slice(0, 300)}`);

        return null;
      }

      return yield* Effect.tryPromise(() => response.text());
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("agent memory: not reached", cause).pipe(Effect.as(null)),
      ),
    );

  return {
    enabled: () => config() !== null,

    /** Hand finished turns to a profile. Idempotent for the same session and messages. */
    ingest: (projectId: string, sessionId: string, messages: ReadonlyArray<Message>) =>
      call(`/profiles/${profileOf(projectId)}/ingest`, {
        sessionId: sessionId.slice(0, 64),
        messages: messages.flatMap((message) =>
          message.content.trim() === ""
            ? []
            : [{ role: message.role, content: message.content.slice(0, MESSAGE_LIMIT) }],
        ),
      }).pipe(Effect.asVoid),

    /** A grounded answer from one profile, or null when Agent Memory is off or fails. */
    recall: (projectId: string, query: string) =>
      call(`/profiles/${profileOf(projectId)}/recall`, {
        query: query.slice(0, QUERY_LIMIT),
        thinkingLevel: "low",
        responseLength: "medium",
      }).pipe(
        Effect.map((raw) =>
          raw === null
            ? null
            : Schema.decodeUnknownOption(Schema.fromJsonString(Recall))(raw).pipe(
                Option.map((value): RecallResult => value.result),
                Option.getOrNull,
              ),
        ),
      ),
  };
});

export type Client = Effect.Success<typeof make>;
