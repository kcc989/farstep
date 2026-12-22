import * as Schema from "effect/Schema";
import { Effort } from "./Controls.ts";
import { AuthSessionId, CredentialId } from "./Ids.ts";

/** The four model credentials the system runs on. */
export const Provider = Schema.Literals([
  "claude-subscription",
  "antigravity-subscription",
  "codex-subscription",
  "openrouter-key",
  "anthropic-key",
]);

export type Provider = typeof Provider.Type;

/**
 * What an organization can sign in with. A subscription belongs to one person, and its
 * provider does not let others use it: only API keys can be shared.
 */
export const TEAM_PROVIDERS: ReadonlyArray<Provider> = ["anthropic-key", "openrouter-key"];

/** Mode A runs the loop in the Thread DO. Mode B drives the vendor CLI in the container. */
export const RunMode = Schema.Literals(["A", "B"]);

export type RunMode = typeof RunMode.Type;

export const CredentialStatus = Schema.Literals(["active", "expiring", "failed"]);

export type CredentialStatus = typeof CredentialStatus.Type;

/** A credential as clients see it. Secret material never leaves the server. */
export const Credential = Schema.Struct({
  id: CredentialId,
  provider: Provider,
  label: Schema.String,
  status: CredentialStatus,
  /** Epoch milliseconds, when the provider gives an expiry. */
  expiresAt: Schema.NullOr(Schema.Number),
  createdAt: Schema.Number,
});

export type Credential = typeof Credential.Type;

/** Credential and model for a project, or the override for one thread. */
export const ModelChoice = Schema.Struct({
  credentialId: CredentialId,
  model: Schema.String,
});

export type ModelChoice = typeof ModelChoice.Type;

/** Models the pickers offer per provider when the owner has changed nothing. */
export const DEFAULT_MODELS: Record<Provider, ReadonlyArray<string>> = {
  "claude-subscription": ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  "codex-subscription": ["gpt-5-codex"],
  "antigravity-subscription": ["gemini-3-pro"],
  "openrouter-key": ["anthropic/claude-sonnet-5.5", "openai/gpt-5", "google/gemini-3-pro"],
  "anthropic-key": ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
};

export const ModelEntry = Schema.Struct({ provider: Provider, model: Schema.String });

export type ModelEntry = typeof ModelEntry.Type;

/** The effort levels one model takes. Empty: its effort cannot be set. */
export const ModelEfforts = Schema.Struct({
  provider: Provider,
  model: Schema.String,
  efforts: Schema.Array(Effort),
});

export type ModelEfforts = typeof ModelEfforts.Type;

/**
 * The owner's changes to the model pickers: models they added to a provider, and
 * models (default or added) they turned off. `favorites` are the models the pickers
 * show first, in the owner's order; clients older than favorites leave it out.
 */
export const ModelSettings = Schema.Struct({
  added: Schema.Array(ModelEntry),
  hidden: Schema.Array(ModelEntry),
  favorites: Schema.optional(Schema.Array(ModelEntry)),
});

export type ModelSettings = typeof ModelSettings.Type;

export const EMPTY_MODEL_SETTINGS: ModelSettings = { added: [], hidden: [], favorites: [] };

/** One model in a provider's own list. */
export const ProviderModel = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
});

export type ProviderModel = typeof ProviderModel.Type;

/**
 * A provider's models. `source` is "provider" when the provider's own API gave the list,
 * "catalog" for the bundled list; `note` says why the provider's list is missing.
 */
export const ProviderModels = Schema.Struct({
  models: Schema.Array(ProviderModel),
  source: Schema.Literals(["provider", "catalog"]),
  note: Schema.NullOr(Schema.String),
  /** Epoch milliseconds when the list was read. Lists are kept until the owner refreshes. */
  checkedAt: Schema.Number,
});

export type ProviderModels = typeof ProviderModels.Type;

/** Most models the owner can add or turn off, in all. */
export const MODEL_SETTINGS_LIMIT = 200;

/** Every model the Models page lists for a provider: defaults first, then added ones. */
export const knownModels = (settings: ModelSettings, provider: Provider): ReadonlyArray<string> => [
  ...new Set([
    ...DEFAULT_MODELS[provider],
    ...settings.added.filter((entry) => entry.provider === provider).map((entry) => entry.model),
  ]),
];

/** The models the pickers offer for a provider: known models less the turned-off ones. */
export const pickerModels = (settings: ModelSettings, provider: Provider): ReadonlyArray<string> =>
  knownModels(settings, provider).filter(
    (model) =>
      !settings.hidden.some((entry) => entry.provider === provider && entry.model === model),
  );

/** One step of an in-app sign-in. */
export const AuthStep = Schema.TaggedUnion({
  /** What the server is doing before the provider answers, such as starting a workspace. */
  Progress: { message: Schema.String },
  /** Open this URL and sign in. */
  OpenUrl: { url: Schema.String },
  /**
   * Enter this code at the URL. The server polls the provider; an AuthInput to `sessionId`
   * (any text) makes it poll at once, for when the owner comes back from the sign-in tab.
   */
  ShowCode: {
    url: Schema.String,
    code: Schema.String,
    sessionId: Schema.optional(AuthSessionId),
  },
  /** The sign-in needs text from the owner, such as a code the provider shows. */
  NeedInput: { sessionId: AuthSessionId, prompt: Schema.String, secret: Schema.Boolean },
  Done: { credential: Credential },
  Failed: { reason: Schema.String },
});

export type AuthStep = typeof AuthStep.Type;

/** The step's kind, for logs. Never carries a URL, code or secret. */
export const authStepKind = (step: AuthStep): string =>
  AuthStep.match(step, {
    Progress: ({ message }) => `progress: ${message.slice(0, 200)}`,
    OpenUrl: () => "open-url",
    ShowCode: () => "show-code",
    NeedInput: () => "need-input",
    Done: () => "done",
    Failed: ({ reason }) => `failed: ${reason}`,
  });
