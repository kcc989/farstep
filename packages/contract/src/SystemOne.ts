import * as Schema from "effect/Schema";

/** One shadow record for the System One eval set: both answers and their latency. */
export const ShadowRecord = Schema.Struct({
  kind: Schema.Literals(["extract", "decide"]),
  at: Schema.Number,
  input: Schema.String,
  baseline: Schema.Json,
  systemOne: Schema.NullOr(Schema.Json),
  systemOneError: Schema.NullOr(Schema.String),
  systemOneMs: Schema.Number,
  adopted: Schema.Boolean,
  /** Filled in when the owner labels the example. */
  label: Schema.NullOr(Schema.Json),
});

export type ShadowRecord = typeof ShadowRecord.Type;

export const ShadowEntry = Schema.Struct({ key: Schema.String, record: ShadowRecord });

export type ShadowEntry = typeof ShadowEntry.Type;
