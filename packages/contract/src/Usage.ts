import * as Schema from "effect/Schema";

/** Tokens and cost of model calls, summed per project, day and model. */
export const UsageRow = Schema.Struct({
  projectId: Schema.String,
  /** UTC day, such as 2026-12-20. */
  day: Schema.String,
  model: Schema.String,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  /**
   * Cost in US dollars as the provider or CLI reports it. For a subscription
   * this is the API-equivalent cost, not what the owner pays.
   */
  costUsd: Schema.Number,
  /** Usage reports summed into this row. */
  calls: Schema.Number,
});

export type UsageRow = typeof UsageRow.Type;

/** What shared projects cost the organization this month, per person who asked for the work. */
export const TeamSpend = Schema.Struct({
  /** UTC month, such as 2026-12. */
  month: Schema.String,
  totalUsd: Schema.Number,
  /** The most the shared projects may cost in a month; null for no limit. */
  limitUsd: Schema.NullOr(Schema.Number),
  people: Schema.Array(
    Schema.Struct({
      /** Null for work that started by itself, such as a scheduled task. */
      userId: Schema.NullOr(Schema.String),
      name: Schema.String,
      costUsd: Schema.Number,
    }),
  ),
});

export type TeamSpend = typeof TeamSpend.Type;

export const USAGE_DAYS = 30;

/** One rate-limit window of a subscription, such as the 5-hour or weekly limit. */
export const UsageWindow = Schema.Struct({
  /** Such as "5-hour", "Weekly" or "Weekly, Opus". */
  label: Schema.String,
  /** 0 to 100. */
  usedPercent: Schema.Number,
  /** Epoch milliseconds, when the provider gives it. */
  resetsAt: Schema.NullOr(Schema.Number),
});

export type UsageWindow = typeof UsageWindow.Type;

/** How much of one signed-in plan is left, as its provider reports it. */
export const PlanUsage = Schema.Struct({
  credentialId: Schema.String,
  provider: Schema.Literals([
    "claude-subscription",
    "antigravity-subscription",
    "codex-subscription",
    "openrouter-key",
    "anthropic-key",
  ]),
  label: Schema.String,
  /** The plan name, such as "plus" or "pro", when the provider gives it. */
  plan: Schema.NullOr(Schema.String),
  windows: Schema.Array(UsageWindow),
  /** Money left on a prepaid account or key, in US dollars. */
  balance: Schema.NullOr(
    Schema.Struct({ remainingUsd: Schema.Number, limitUsd: Schema.NullOr(Schema.Number) }),
  ),
  /** ChatGPT credits left. They are not dollars, and their price varies. */
  credits: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  /** Epoch milliseconds when the numbers were read; null when never read. */
  checkedAt: Schema.NullOr(Schema.Number),
  /** Why numbers are missing or how they were read, in plain words. */
  note: Schema.NullOr(Schema.String),
});

export type PlanUsage = typeof PlanUsage.Type;
