/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-chained-type-assertions -- This wraps every RPC handler of the Api generically. The RPC server has already decoded each payload with its schema; the wrapper only reads the id fields it checks and passes the rest through untouched. */
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { CurrentSpace } from "./Spaces.ts";

/** The ids a call names, which decide whose data it touches. */
export interface CallIds {
  readonly projectId: string | null;
  readonly threadId: string | null;
  /** A credential, or a sign-in session (named by its credential id). */
  readonly credentialId: string | null;
  /** The call names the organization's own keys, not the caller's. */
  readonly team: boolean;
}

/** What `admit` decided for a call. */
export interface Admitted {
  /** Another project id to use, or null to keep the one in the payload. */
  readonly projectId: string | null;
  /** The space the call acts in. */
  readonly space: string;
  /** For a stream: ends when the caller may no longer read it. Null when that cannot change. */
  readonly until: Effect.Effect<void, unknown, unknown> | null;
}

const field = (payload: Readonly<Record<string, unknown>>, key: string) => {
  const value = payload[key];

  return typeof value === "string" ? value : null;
};

export const idsOf = (payload: unknown): CallIds => {
  const record: Readonly<Record<string, unknown>> =
    typeof payload === "object" && payload !== null ? { ...payload } : {};

  return {
    projectId: field(record, "projectId"),
    threadId: field(record, "threadId"),
    credentialId: field(record, "credentialId") ?? field(record, "sessionId"),
    team: record["team"] === true,
  };
};

/**
 * Wrap every handler so it runs only after `admit` passes. `admit` may name
 * another project id to use (the caller's own general scope for "general") and names the
 * space the handler acts in: the caller's own, or the organization's for a shared project.
 * Stream handlers stay streams.
 */
export const guard = <H extends object>(
  handlers: H,
  streams: ReadonlySet<string>,
  // The handlers' own error and context types already cover what admit needs.
  admit: (tag: string, ids: CallIds) => Effect.Effect<Admitted, unknown, unknown>,
): H => {
  const out: Record<string, (payload: unknown, options: unknown) => unknown> = {};

  for (const [tag, handler] of Object.entries(handlers)) {
    // SAFETY: every entry of an RPC handler map is (payload, options) => Effect | Stream.
    const run = handler as (payload: unknown, options: unknown) => unknown;

    out[tag] = (payload, options) => {
      const admitted = admit(tag, idsOf(payload)).pipe(
        Effect.map(({ projectId, space, until }) => ({
          space,
          until,
          next:
            projectId === null || typeof payload !== "object" || payload === null
              ? payload
              : { ...payload, projectId },
        })),
      );

      return streams.has(tag)
        ? Stream.unwrap(
            Effect.map(admitted, ({ next, space, until }) => {
              // SAFETY: a stream RPC's handler returns a Stream.
              const stream = (run(next, options) as Stream.Stream<unknown, unknown>).pipe(
                Stream.provideService(CurrentSpace, space),
              );

              return until === null ? stream : Stream.interruptWhen(stream, until);
            }),
          )
        : Effect.flatMap(
            admitted,
            // SAFETY: every other handler returns an Effect.
            ({ next, space }) =>
              (run(next, options) as Effect.Effect<unknown, unknown>).pipe(
                Effect.provideService(CurrentSpace, space),
              ),
          );
    };
  }

  // SAFETY: out has the keys of handlers, each wrapping its handler with the same types.
  return out as H;
};
