/** What a test and the guard say to each other. */
import * as Schema from "effect/Schema";

export const KEY_HEADER = "x-farstep-test-key";

export const Start = Schema.Struct({
  hours: Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 72 })),
  /** The token that GitHub signs for a job. */
  job: Schema.String,
});

export const Started = Schema.Struct({
  stage: Schema.String,
  key: Schema.String,
  accountId: Schema.String,
  prefix: Schema.String,
});

const Tag = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/));

export const Wanted = Schema.Struct({ workspace: Tag, sandbox: Tag });

export const Looked = Schema.Struct({
  workspace: Schema.NullOr(Schema.String),
  sandbox: Schema.NullOr(Schema.String),
});
