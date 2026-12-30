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

export const ModelEntry = Schema.Struct({ provider: Provider, model: Schema.String });

export type ModelEntry = typeof ModelEntry.Type;

/** The effort levels one model takes. Empty: its effort cannot be set. */
export const ModelEfforts = Schema.Struct({
  provider: Provider,
  model: Schema.String,
  efforts: Schema.Array(Effort),
  /** The level it runs at when nobody chose one. Missing from an older server. */
  usual: Schema.optional(Effort),
});

export type ModelEfforts = typeof ModelEfforts.Type;

/** Which credential answers Claude chats when the owner has both an API key and a subscription. */
export const ClaudeChats = Schema.Literals(["key", "subscription"]);

export type ClaudeChats = typeof ClaudeChats.Type;

/**
 * The owner's one list of models, as changes to the default one: models they added, and
 * models (default or added) they took out. `favorites` holds the order: these models come
 * first, in this order. Read the list with `modelList` and change it with `withList`.
 *
 * `defaults` is the default list. The server chooses it from what each provider offers now
 * and sends it with the settings; it is never saved.
 *
 * Clients older than an optional field save without it; the server then keeps the saved value.
 */
export const ModelSettings = Schema.Struct({
  added: Schema.Array(ModelEntry),
  hidden: Schema.Array(ModelEntry),
  favorites: Schema.optional(Schema.Array(ModelEntry)),
  /** Missing is "key": it starts at once, and the subscription is left for work on code. */
  claudeChats: Schema.optional(ClaudeChats),
  defaults: Schema.optional(Schema.Array(ModelEntry)),
  /**
   * The sign-ins that take over when a plan is used up, in this order. Missing or empty: a thread
   * waits for the reset.
   */
  fallbacks: Schema.optional(Schema.Array(CredentialId)),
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

/** The Claude subscription and the Anthropic API key take the same model ids. */
const CLAUDE: ReadonlyArray<Provider> = ["claude-subscription", "anthropic-key"];

/** The providers that take a provider's model ids: itself, and its twin when it has one. */
const twins = (provider: Provider): ReadonlyArray<Provider> =>
  CLAUDE.includes(provider) ? CLAUDE : [provider];

const sameEntry = (a: ModelEntry) => (b: ModelEntry) =>
  a.provider === b.provider && a.model === b.model;

/** A model that the owner put in order stays when the provider's defaults move on. */
const ownModels = (settings: ModelSettings, provider: Provider): ReadonlyArray<string> => [
  ...new Set(
    [...(settings.defaults ?? []), ...settings.added, ...(settings.favorites ?? [])].flatMap(
      (entry) => (entry.provider === provider ? [entry.model] : []),
    ),
  ),
];

/** Every model a provider runs that the settings name, in the list or not. */
export const knownModels = (settings: ModelSettings, provider: Provider): ReadonlyArray<string> => [
  ...new Set(twins(provider).flatMap((twin) => ownModels(settings, twin))),
];

/** The models of the owner's list that a provider runs. One twin that shows a model is enough. */
export const pickerModels = (
  settings: ModelSettings,
  provider: Provider,
): ReadonlyArray<string> => [
  ...new Set(
    twins(provider).flatMap((twin) =>
      ownModels(settings, twin).filter(
        (model) => !settings.hidden.some(sameEntry({ provider: twin, model })),
      ),
    ),
  ),
];

/**
 * What makes two providers' ids the same model: OpenRouter's "anthropic/claude-sonnet-5.5"
 * is Anthropic's "claude-sonnet-5-5".
 */
export const modelKey = (model: string): string =>
  (model.split("/").at(-1) ?? model).toLowerCase().replaceAll(".", "-");

const brandWords = new Map([
  ["gpt", "GPT"],
  ["claude", ""],
  ["openai", ""],
  ["anthropic", ""],
]);

/**
 * A model id as people read it: "claude-opus-5-5" is "Opus 5.5",
 * "gpt-5-codex" is "GPT-5 Codex", "anthropic/claude-sonnet-5.5" is "Sonnet 5.5".
 */
export const modelName = (model: string) => {
  const id = model.split("/").at(-1) ?? model;

  const words = id
    .split("-")
    .map((word) => brandWords.get(word.toLowerCase()) ?? word)
    .filter((word) => word !== "");

  const parts: Array<string> = [];

  for (const word of words) {
    const last = parts.at(-1);

    // Version digits join with a dot: "5", "5" is "5.5". GPT keeps its hyphen.
    if (last !== undefined && /^\d+(\.\d+)?$/.test(word) && /\d$/.test(last))
      parts[parts.length - 1] = `${last}.${word}`;
    else if (last === "GPT" && /^\d/.test(word)) parts[parts.length - 1] = `GPT-${word}`;
    else parts.push(/^\d/.test(word) ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
  }

  return parts.join(" ");
};

/** Which provider runs a model that several can: plans already paid for, then keys. */
export const RUN_ORDER: ReadonlyArray<Provider> = [
  "claude-subscription",
  "codex-subscription",
  "antigravity-subscription",
  "anthropic-key",
  "openrouter-key",
];

/** The models a menu shows at once, each with a number key; the rest are under More models. */
export const FRONT_MODELS = 8;

/** One model of the list, with each provider that runs it and its id there, best first. */
export interface ListedModel {
  readonly key: string;
  readonly runs: ReadonlyArray<ModelEntry>;
}

/** Entries as models: one per key, in the order they first come. */
export const groupModels = (entries: ReadonlyArray<ModelEntry>): ReadonlyArray<ListedModel> => {
  const groups = new Map<string, Array<ModelEntry>>();

  for (const entry of entries) {
    const key = modelKey(entry.model);
    const group = groups.get(key) ?? [];

    if (!group.some(sameEntry(entry))) group.push(entry);

    groups.set(key, group);
  }

  return [...groups].map(([key, runs]) => ({
    key,
    runs: runs.toSorted((a, b) => RUN_ORDER.indexOf(a.provider) - RUN_ORDER.indexOf(b.provider)),
  }));
};

/** The owner's list: each model once, in their order. */
export const modelList = (settings: ModelSettings): ReadonlyArray<ListedModel> => {
  const shown = Provider.literals.flatMap((provider) =>
    pickerModels(settings, provider).map((model): ModelEntry => ({ provider, model })),
  );

  const first = (settings.favorites ?? []).filter((entry) => shown.some(sameEntry(entry)));

  return groupModels([...first, ...shown]);
};

/** The settings that make `list` the owner's list. */
export const withList = (
  settings: ModelSettings,
  list: ReadonlyArray<ListedModel>,
): ModelSettings => {
  const entries = list.flatMap((item) => item.runs);
  const defaults = settings.defaults ?? [];

  return {
    ...settings,
    added: entries.filter((entry) => !defaults.some(sameEntry(entry))),
    // What was taken out before stays out, also while it is not a default.
    hidden: [
      ...settings.hidden,
      ...defaults.filter((entry) => !settings.hidden.some(sameEntry(entry))),
    ].filter((entry) => !list.some((item) => item.key === modelKey(entry.model))),
    favorites: entries,
  };
};

/** The provider an id most likely belongs to, for an id that no provider's list has. */
export const guessProvider = (model: string): Provider =>
  model.includes("/")
    ? "openrouter-key"
    : /^claude/i.test(model)
      ? "claude-subscription"
      : /^gemini/i.test(model)
        ? "antigravity-subscription"
        : /^(gpt|o\d|codex)/i.test(model)
          ? "codex-subscription"
          : "openrouter-key";

/** A model a picker offers: the credential and id to save for it. */
export interface Offer {
  readonly key: string;
  readonly choice: ModelChoice;
  readonly provider: Provider;
  /** The account's label, only when two accounts of one provider run the model; else "". */
  readonly account: string;
}

/**
 * What the pickers offer: each model of the list that a working credential runs, once, on the
 * first provider in RUN_ORDER. Two accounts of that provider are two offers. The server can
 * still move a Claude model between the subscription and the key (`ModelRoute`).
 */
export const offersOf = (
  settings: ModelSettings,
  credentials: ReadonlyArray<Pick<Credential, "id" | "provider" | "label" | "status">>,
): ReadonlyArray<Offer> => {
  const working = credentials.filter((credential) => credential.status !== "failed");

  return modelList(settings).flatMap(({ key, runs }) => {
    const run = runs.find((entry) => working.some((item) => item.provider === entry.provider));

    if (run === undefined) return [];

    const accounts = working.filter((item) => item.provider === run.provider);

    return accounts.map((item) => ({
      key,
      choice: { credentialId: item.id, model: run.model },
      provider: run.provider,
      account: accounts.length > 1 ? item.label : "",
    }));
  });
};

/** The offer that stands for a saved choice: the same one, else the same model elsewhere. */
export const offerFor = (
  offers: ReadonlyArray<Offer>,
  choice: ModelChoice | null,
): Offer | undefined =>
  choice === null
    ? undefined
    : (offers.find(
        (offer) =>
          offer.choice.credentialId === choice.credentialId && offer.choice.model === choice.model,
      ) ?? offers.find((offer) => offer.key === modelKey(choice.model)));

/**
 * Who made a model, whichever sign-in runs it: "openai/gpt-6" and "gpt-6" are both of "openai".
 * Null: the id does not say.
 */
export const vendorOf = (model: string): string | null => {
  const id = model.toLowerCase().replace(/^~/, "");

  if (id.includes("/")) {
    const [vendor = ""] = id.split("/");

    // OpenRouter's own ids, such as "openrouter/auto", stand for the model of anyone.
    return vendor === "" || vendor === "openrouter" ? null : vendor;
  }

  return id.startsWith("claude")
    ? "anthropic"
    : id.startsWith("gemini")
      ? "google"
      : /^(gpt|o\d|codex)/.test(id)
        ? "openai"
        : null;
};

/**
 * The first offer from another vendor than `model`. Undefined when there is none, or when it is
 * not known who made `model`.
 */
export const offerOfOtherVendor = (
  offers: ReadonlyArray<Offer>,
  model: string,
): Offer | undefined => {
  const own = vendorOf(model);

  return own === null
    ? undefined
    : offers.find((offer) => {
        const vendor = vendorOf(offer.choice.model);

        return vendor !== null && vendor !== own;
      });
};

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
