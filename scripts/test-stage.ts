/** The names of test deployments, and what a person can set for one (scripts/test-deploy.ts). */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const MINUTE = 60_000;

/** `test-<minute it may be removed, base 36>-<random>`. */
const STAGE = /^test-([0-9a-z]{5})-[0-9a-f]{4}$/;

export const isTestStage = (stage: string) => STAGE.test(stage);

export const newStage = (hours: number, now = Date.now()) =>
  `test-${Math.ceil(now / MINUTE + hours * 60).toString(36)}-${crypto.randomUUID().slice(0, 4)}`;

/** When a test deployment may be removed; null for any other stage. */
export const expiryOf = (stage: string) => {
  const minute = STAGE.exec(stage)?.[1];

  return minute === undefined ? null : new Date(Number.parseInt(minute, 36) * MINUTE);
};

/** The test deployments that resources with these names belong to. */
export const stagesIn = (prefix: string, names: ReadonlyArray<string>) => {
  const stages = names.flatMap((name) =>
    name.startsWith(`${prefix}-`)
      ? (/^[a-z]+(?:-containers)?-(test-[0-9a-z]{5}-[0-9a-f]{4})(?:-|$)/.exec(
          name.slice(prefix.length + 1),
        )?.[1] ?? [])
      : [],
  );

  return [...new Set(stages)].toSorted();
};

/** Whether this is the address of a test deployment's server. */
export const isTestApi = (url: string) =>
  /^https:\/\/[a-z0-9-]+-api-test-[0-9a-z]{5}-[0-9a-f]{4}-[a-z0-9]+\.[a-z0-9-]+\.workers\.dev$/.test(
    url,
  );

/**
 * Whether a resource belongs to this test deployment. The whole stage name must be there: what
 * matches is deleted, and another test deployment differs in a letter or two.
 */
export const isPartOf = (prefix: string, stage: string, name: string) =>
  stagesIn(prefix, [name]).includes(stage);

const Check = Schema.Struct({
  name: Schema.Literals([
    "smoke",
    "probe",
    "pipeline",
    "pipeline-speed",
    "vault",
    "preview",
    "copies",
    "rewind",
    "background",
    "busy",
    "context",
    "journey",
    "backup",
    "threads",
    "types",
    "ready",
    "flow",
    "speed",
    "signin",
    "signin-agy",
    "work",
    "artifacts",
    "first-run",
    "scenarios",
    "search",
    "fix",
    "guard-eval",
    "merge-eval",
  ]),
  /** What the check gets as its argument, such as the tasks of `work`. */
  only: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  /** A failure is shown and does not fail the run. */
  optional: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
});

/** Those that run when none is named. `artifacts` and `rewind` are not here: they need a model. */
const CHECKS: ReadonlyArray<typeof Check.Encoded> = [
  { name: "smoke" },
  { name: "probe", optional: true },
  { name: "pipeline" },
  { name: "vault" },
  { name: "preview" },
  { name: "copies" },
  { name: "journey" },
  { name: "flow" },
  { name: "speed", optional: true },
  { name: "signin" },
  { name: "signin-agy" },
  // Last: a restore replaces all that is there.
  { name: "backup" },
];

/** A project that a test deployment starts with. */
export const SeedProject = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  /** A repository stored in the deployment, empty or a copy of a public one. */
  code: Schema.optional(
    Schema.Struct({ name: Schema.String, importUrl: Schema.optional(Schema.String) }),
  ),
});

export const TestConfig = Schema.Struct({
  /** After this a sweep removes the deployment, if nothing did before. */
  hours: Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 72 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(2)),
  ),
  /** `run` leaves the deployment for its hours, so a person can look at it. */
  keep: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  /**
   * Settings of the deploy. The name, the domains and Cloudflare Access are not among them:
   * those would reach the resources of production.
   */
  settings: Schema.Struct({
    FARSTEP_EMAIL_FROM: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  /** Model keys to store: the provider, and the environment variable that holds its key. */
  keys: Schema.Struct({
    "openrouter-key": Schema.optionalKey(Schema.String),
    "anthropic-key": Schema.optionalKey(Schema.String),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  /** The only OpenRouter models that the deployment offers, first choice first. */
  models: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(["deepseek/deepseek-v4.1-flash-1214"])),
  ),
  projects: Schema.Array(SeedProject).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  checks: Schema.Array(Check).pipe(Schema.withDecodingDefaultKey(Effect.succeed(CHECKS))),
});

export type TestConfig = typeof TestConfig.Type;
