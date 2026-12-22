import type { UsageWindow } from "@farstep/contract/Usage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Read how much of a plan is left. Each provider has its own source:
 *
 * - Claude: the `anthropic-ratelimit-unified-*` headers on Claude Code's own
 *   API responses, seen by the egress proxy. A `claude setup-token` token has
 *   no `user:profile` scope, so Claude's usage endpoint refuses it.
 * - ChatGPT: the usage endpoint the Codex CLI reads for `/status`.
 * - Antigravity: `agy usage --json` in the workspace, the documented way.
 * - OpenRouter: `GET /api/v1/key` and `GET /api/v1/credits`.
 *
 * None of these is a stable public API, so every schema accepts missing fields.
 */

export class PlanUsageError extends Schema.TaggedError<PlanUsageError>()("PlanUsageError", {
  message: Schema.String,
}) {}

/** What a provider reports, before it is stored with its time. */
export interface Reading {
  readonly plan: string | null;
  readonly windows: ReadonlyArray<UsageWindow>;
  readonly balance: { readonly remainingUsd: number; readonly limitUsd: number | null } | null;
  /** ChatGPT credits, which are not dollars. */
  readonly credits: number | null;
}

const maybe = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const AnyNumber = Schema.Union([Schema.Number, Schema.NumberFromString]);

const clamp = (percent: number) => Math.min(100, Math.max(0, percent));

/** Epoch seconds or epoch milliseconds, as epoch milliseconds. */
const epochMs = (value: number) => (value < 1e12 ? value * 1000 : value);

const isoMs = (value: string) => {
  const parsed = Date.parse(value);

  return Number.isNaN(parsed) ? null : parsed;
};

/* ---------- Claude ---------- */

const CLAUDE_WINDOW_LABELS = new Map([
  ["5h", "5-hour"],
  ["7d", "Weekly"],
  ["7d_opus", "Weekly, Opus"],
  ["7d_sonnet", "Weekly, Sonnet"],
]);

const CLAUDE_PREFIX = "anthropic-ratelimit-unified-";

const CLAUDE_SUFFIX = "-utilization";

/**
 * Claude's unified rate-limit headers: `anthropic-ratelimit-unified-<window>-utilization`
 * (a fraction from 0 to 1) and `-reset` (epoch seconds). Empty when none are present.
 */
export const claudeWindows = (headers: Headers): ReadonlyArray<UsageWindow> => {
  const windows: Array<UsageWindow> = [];

  for (const [name, value] of headers) {
    if (!name.startsWith(CLAUDE_PREFIX) || !name.endsWith(CLAUDE_SUFFIX)) continue;

    const key = name.slice(CLAUDE_PREFIX.length, -CLAUDE_SUFFIX.length);
    const used = Number(value);

    if (value.trim() === "" || !Number.isFinite(used)) continue;

    const reset = Number(headers.get(`${CLAUDE_PREFIX}${key}-reset`) ?? "");

    windows.push({
      label: CLAUDE_WINDOW_LABELS.get(key) ?? key,
      usedPercent: clamp(used * 100),
      resetsAt: Number.isFinite(reset) && reset > 0 ? epochMs(reset) : null,
    });
  }

  return windows.toSorted((a, b) => a.label.localeCompare(b.label));
};

/* ---------- ChatGPT ---------- */

const CodexWindow = Schema.Struct({
  used_percent: AnyNumber,
  limit_window_seconds: maybe(AnyNumber),
  reset_after_seconds: maybe(AnyNumber),
  reset_at: maybe(AnyNumber),
});

export const CodexUsage = Schema.Struct({
  plan_type: maybe(Schema.String),
  rate_limit: maybe(
    Schema.Struct({ primary_window: maybe(CodexWindow), secondary_window: maybe(CodexWindow) }),
  ),
  credits: maybe(Schema.Struct({ has_credits: maybe(Schema.Boolean), balance: maybe(AnyNumber) })),
});

const windowLabel = (seconds: number | null | undefined, fallback: string) => {
  if (seconds === null || seconds === undefined) return fallback;

  const hours = seconds / 3600;

  if (hours >= 24 * 6) return "Weekly";

  if (hours >= 23) return "Daily";

  return `${Math.round(hours)}-hour`;
};

const codexWindow = (window: typeof CodexWindow.Type, fallback: string, now: number) => {
  const after = window.reset_after_seconds;

  const resetsAt =
    window.reset_at !== null && window.reset_at !== undefined
      ? epochMs(window.reset_at)
      : after === null || after === undefined
        ? null
        : now + after * 1000;

  return {
    label: windowLabel(window.limit_window_seconds, fallback),
    usedPercent: clamp(window.used_percent),
    resetsAt,
  };
};

export const codexReading = (usage: typeof CodexUsage.Type, now: number): Reading => {
  const windows: Array<UsageWindow> = [];
  const primary = usage.rate_limit?.primary_window;
  const secondary = usage.rate_limit?.secondary_window;

  if (primary !== null && primary !== undefined) windows.push(codexWindow(primary, "5-hour", now));

  if (secondary !== null && secondary !== undefined)
    windows.push(codexWindow(secondary, "Weekly", now));

  // The Codex CLI prints this number as "N credits": it is not an amount of money.
  const credits = usage.credits?.balance ?? 0;

  return {
    plan: usage.plan_type ?? null,
    windows,
    balance: null,
    credits: credits > 0 && usage.credits?.has_credits !== false ? credits : null,
  };
};

/* ---------- OpenRouter ---------- */

export const OpenRouterKey = Schema.Struct({
  data: Schema.Struct({
    limit: maybe(Schema.Number),
    limit_remaining: maybe(Schema.Number),
    limit_reset: maybe(Schema.String),
    is_free_tier: maybe(Schema.Boolean),
  }),
});

export const OpenRouterCredits = Schema.Struct({
  data: Schema.Struct({ total_credits: Schema.Number, total_usage: Schema.Number }),
});

export const openRouterReading = (
  key: typeof OpenRouterKey.Type,
  credits: typeof OpenRouterCredits.Type | null,
): Reading => {
  const limit = key.data.limit ?? null;
  const remaining = key.data.limit_remaining ?? null;
  const reset = key.data.limit_reset ?? null;
  const windows: Array<UsageWindow> = [];

  if (limit !== null && limit > 0 && remaining !== null) {
    windows.push({
      label: reset === null ? "Key limit" : `Key limit (${reset})`,
      usedPercent: clamp(((limit - remaining) / limit) * 100),
      resetsAt: null,
    });
  }

  const balance =
    credits !== null
      ? {
          remainingUsd: Math.max(0, credits.data.total_credits - credits.data.total_usage),
          limitUsd: credits.data.total_credits,
        }
      : remaining !== null
        ? { remainingUsd: remaining, limitUsd: limit }
        : null;

  return { plan: key.data.is_free_tier === true ? "free" : null, windows, balance, credits: null };
};

/* ---------- Antigravity ---------- */

const AgyBucket = Schema.Struct({
  name: maybe(Schema.String),
  display_name: maybe(Schema.String),
  displayName: maybe(Schema.String),
  window: maybe(Schema.String),
  disabled: maybe(Schema.Boolean),
  remaining_fraction: maybe(AnyNumber),
  remainingFraction: maybe(AnyNumber),
  remaining: maybe(
    Schema.Struct({ remaining_fraction: maybe(AnyNumber), remainingFraction: maybe(AnyNumber) }),
  ),
  reset_time: maybe(Schema.String),
  resetTime: maybe(Schema.String),
});

const AgyGroup = Schema.Struct({
  name: maybe(Schema.String),
  display_name: maybe(Schema.String),
  displayName: maybe(Schema.String),
  buckets: maybe(Schema.Array(AgyBucket)),
});

/** `agy usage --json`: `{ status, command: { name: "usage", data: { groups } } }`, or `{ groups }`. */
export const AgyReport = Schema.Struct({
  command: maybe(
    Schema.Struct({ data: maybe(Schema.Struct({ groups: maybe(Schema.Array(AgyGroup)) })) }),
  ),
  groups: maybe(Schema.Array(AgyGroup)),
});

const firstText = (...values: ReadonlyArray<string | null | undefined>) =>
  values.find((value): value is string => value !== null && value !== undefined && value !== "") ??
  null;

/** "Gemini Models" and "Five Hour Limit Remaining" as "Gemini, 5-hour". */
const agyLabel = (group: string | null, bucket: string) => {
  const name =
    bucket
      .replace(/\s+remaining$/i, "")
      .replace(/\s+limit$/i, "")
      .replace(/^five[ -]hour$/i, "5-hour") || bucket;

  return group === null ? name : `${group.replace(/\s+models$/i, "")}, ${name}`;
};

export const agyReading = (report: typeof AgyReport.Type): Reading => {
  const groups = report.command?.data?.groups ?? report.groups ?? [];
  const windows: Array<UsageWindow> = [];

  for (const group of groups) {
    const groupName = firstText(group.display_name, group.displayName, group.name);

    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled === true) continue;

      const fraction =
        bucket.remaining_fraction ??
        bucket.remainingFraction ??
        bucket.remaining?.remaining_fraction ??
        bucket.remaining?.remainingFraction ??
        null;

      if (fraction === null) continue;

      const name =
        firstText(bucket.display_name, bucket.displayName, bucket.name, bucket.window) ?? "Quota";

      const reset = firstText(bucket.reset_time, bucket.resetTime);

      windows.push({
        label: agyLabel(groupName, name),
        usedPercent: clamp((1 - fraction) * 100),
        resetsAt: reset === null ? null : isoMs(reset),
      });
    }
  }

  return { plan: null, windows, balance: null, credits: null };
};

/** The JSON object in `agy usage --json` output, which may follow other lines. */
export const parseAgyOutput = (stdout: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(AgyReport))(
    stdout.slice(Math.max(0, stdout.indexOf("{"))),
  ).pipe(
    Effect.map(agyReading),
    Effect.mapError(() => new PlanUsageError({ message: "agy usage gave no report" })),
  );

/* ---------- Fetching ---------- */

const getJson = <S extends Schema.Top>(schema: S, url: string, headers: Headers) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch(url, { headers }),
      catch: () => new PlanUsageError({ message: "could not reach the provider" }),
    });

    if (!response.ok)
      return yield* new PlanUsageError({
        message: `${new URL(url).host} answered ${response.status}`,
      });

    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new PlanUsageError({ message: "the provider's answer was cut off" }),
    });

    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new PlanUsageError({ message: "the provider's answer changed shape" })),
    );
  });

export const fetchCodex = (token: string, accountId: string | null) =>
  Effect.gen(function* () {
    const headers = new Headers({
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "user-agent": "codex_cli_rs",
    });

    if (accountId !== null) headers.set("chatgpt-account-id", accountId);

    const usage = yield* getJson(CodexUsage, "https://chatgpt.com/backend-api/wham/usage", headers);

    return codexReading(usage, Date.now());
  });

export const fetchOpenRouter = (key: string) =>
  Effect.gen(function* () {
    const headers = new Headers({ authorization: `Bearer ${key}` });

    const [info, credits] = yield* Effect.all(
      [
        getJson(OpenRouterKey, "https://openrouter.ai/api/v1/key", headers),
        // Some keys cannot read account credits: the key limit still shows.
        getJson(OpenRouterCredits, "https://openrouter.ai/api/v1/credits", headers).pipe(
          Effect.orElseSucceed(() => null),
        ),
      ],
      { concurrency: 2 },
    );

    return openRouterReading(info, credits);
  });
