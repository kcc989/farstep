/* oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-chained-type-assertions -- This wraps every RPC handler of the Api generically. The RPC server has already decoded each payload with its schema; the wrapper only reads the id fields it checks and passes the rest through untouched. */
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** The ids a call names, which decide whose data it touches. */
export interface CallIds {
  readonly projectId: string | null;
  readonly threadId: string | null;
  /** A credential, or a sign-in session (named by its credential id). */
  readonly credentialId: string | null;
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
  };
};

/**
 * Wrap every handler so it runs only after `admit` passes. `admit` may name
 * another project id to use (the caller's own general scope for "general").
 * Stream handlers stay streams.
 */
export const guard = <H extends object>(
  handlers: H,
  streams: ReadonlySet<string>,
  // The handlers' own error and context types already cover what admit needs.
  admit: (tag: string, ids: CallIds) => Effect.Effect<string | null, unknown, unknown>,
): H => {
  const out: Record<string, (payload: unknown, options: unknown) => unknown> = {};

  for (const [tag, handler] of Object.entries(handlers)) {
    // SAFETY: every entry of an RPC handler map is (payload, options) => Effect | Stream.
    const run = handler as (payload: unknown, options: unknown) => unknown;

    out[tag] = (payload, options) => {
      const admitted = admit(tag, idsOf(payload)).pipe(
        Effect.map((projectId) =>
          projectId === null || typeof payload !== "object" || payload === null
            ? payload
            : { ...payload, projectId },
        ),
      );

      return streams.has(tag)
        ? Stream.unwrap(
            Effect.map(
              admitted,
              // SAFETY: a stream RPC's handler returns a Stream.
              (next) => run(next, options) as Stream.Stream<unknown, unknown>,
            ),
          )
        : Effect.flatMap(
            admitted,
            // SAFETY: every other handler returns an Effect.
            (next) => run(next, options) as Effect.Effect<unknown, unknown>,
          );
    };
  }

  // SAFETY: out has the keys of handlers, each wrapping its handler with the same types.
  return out as H;
};
