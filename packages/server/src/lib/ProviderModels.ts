import type { Provider, ProviderModel } from "@farstep/contract/Credential";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AccessGrant } from "./Secrets.ts";

/**
 * The models a provider offers, for the Models settings page. Each provider has its own list:
 *
 * - Claude: `GET /v1/models` with the `claude setup-token` token (OAuth beta header).
 * - ChatGPT: the model catalog the Codex CLI reads, `GET /backend-api/codex/models`.
 * - OpenRouter: the public `GET /api/v1/models`.
 * - Antigravity: `agy models` in the workspace (see Credential.agyModels and parseAgyModels).
 *
 * All of them fall back to pi-ai's bundled catalog when the provider gives no list.
 */

export class ModelListError extends Schema.TaggedError<ModelListError>()("ModelListError", {
  message: Schema.String,
}) {}

/** The version the Codex catalog is asked for; the server shapes its answer to it. */
const CODEX_CLIENT_VERSION = "0.179.0";

const getJson = <S extends Schema.Top>(schema: S, url: string, headers: Headers) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch(url, { headers }),
      catch: () => new ModelListError({ message: "could not reach the provider" }),
    });

    if (!response.ok)
      return yield* new ModelListError({
        message: `${new URL(url).host} answered ${response.status}`,
      });

    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new ModelListError({ message: "the provider's answer was cut off" }),
    });

    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new ModelListError({ message: "the provider's answer changed shape" })),
    );
  });

const maybeString = Schema.optional(Schema.NullOr(Schema.String));

const AnthropicModels = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, display_name: maybeString })),
});

const CodexModels = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({ slug: Schema.String, display_name: maybeString, visibility: maybeString }),
  ),
});

const OpenRouterModels = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: maybeString })),
});

const fetchClaude = (token: string) =>
  getJson(
    AnthropicModels,
    "https://api.anthropic.com/v1/models?limit=1000",
    new Headers({
      authorization: `Bearer ${token}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "oauth-2025-04-20",
      accept: "application/json",
    }),
  ).pipe(
    Effect.map((body) =>
      body.data.map((item): ProviderModel => ({ id: item.id, name: item.display_name ?? null })),
    ),
  );

const fetchAnthropic = (key: string) =>
  getJson(
    AnthropicModels,
    "https://api.anthropic.com/v1/models?limit=1000",
    new Headers({
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      accept: "application/json",
    }),
  ).pipe(
    Effect.map((body) =>
      body.data.map((item): ProviderModel => ({ id: item.id, name: item.display_name ?? null })),
    ),
  );

const fetchCodex = (token: string, accountId: string | null) => {
  const headers = new Headers({
    authorization: `Bearer ${token}`,
    accept: "application/json",
    "user-agent": "codex_cli_rs",
  });

  if (accountId !== null) headers.set("chatgpt-account-id", accountId);

  return getJson(
    CodexModels,
    `https://chatgpt.com/backend-api/codex/models?client_version=${CODEX_CLIENT_VERSION}`,
    headers,
  ).pipe(
    Effect.map((body) =>
      // Hidden models still run; the CLI only leaves them out of its own picker.
      body.models.map((item): ProviderModel => ({
        id: item.slug,
        name: item.display_name ?? null,
      })),
    ),
  );
};

const fetchOpenRouter = getJson(
  OpenRouterModels,
  "https://openrouter.ai/api/v1/models",
  new Headers({ accept: "application/json" }),
).pipe(
  Effect.map((body) =>
    body.data.map((item): ProviderModel => ({ id: item.id, name: item.name ?? null })),
  ),
);

const bundledModels: Record<Provider, () => ReadonlyArray<{ id: string; name: string }>> = {
  "claude-subscription": () => anthropicProvider().getModels(),
  "codex-subscription": () => openaiCodexProvider().getModels(),
  "antigravity-subscription": () => googleProvider().getModels(),
  "openrouter-key": () => openrouterProvider().getModels(),
  "anthropic-key": () => anthropicProvider().getModels(),
};

/** The bundled list, for when the provider gives none. */
export const catalog = (provider: Provider): ReadonlyArray<ProviderModel> =>
  bundledModels[provider]()
    // Dated snapshots ("claude-haiku-4-5-20251001") repeat their alias.
    .filter((model) => !/-\d{8}$/.test(model.id))
    .map((model): ProviderModel => ({ id: model.id, name: model.name }));

/** Model ids in `agy models` output: JSON when the CLI gives it, else one model per line. */
export const parseAgyModels = (output: string): ReadonlyArray<ProviderModel> => {
  // oxlint-disable-next-line no-control-regex
  const text = output.replaceAll(/\u001B\[[0-9;?]*[A-Za-z]/g, "");
  const fromJson = agyJson(text);

  if (fromJson.length > 0) return fromJson;

  const ids = text
    .split("\n")
    .map(
      (line) =>
        line
          .trim()
          .replace(/^([-*•>]|\d+[.)])\s+/, "")
          .replace(/\s*\((current|default|selected)\)\s*$/i, "")
          .split(/\s{2,}|\t/)[0]
          ?.trim() ?? "",
    )
    .filter(
      (line) =>
        line !== "" &&
        line.length <= 100 &&
        !line.endsWith(":") &&
        !/^(usage|error|warning|note|tip|run |available|loading|signed|logged|checking|updat)/i.test(
          line,
        ) &&
        !/unknown (flag|option|command)|https?:\/\/|--json/i.test(line),
    );

  return [...new Set(ids)].map((id): ProviderModel => ({ id, name: null }));
};

const AgyModelItem = Schema.Union([
  Schema.String,
  Schema.Struct({
    slug: maybeString,
    id: maybeString,
    model: maybeString,
    modelId: maybeString,
    name: maybeString,
    display_name: maybeString,
    displayName: maybeString,
    label: maybeString,
  }),
]);

const AgyModelArray = Schema.Array(AgyModelItem);

type AgyModelArray = typeof AgyModelArray.Type;

const maybeModels = Schema.optional(Schema.NullOr(AgyModelArray));

const AgyModelData = Schema.optional(
  Schema.NullOr(Schema.Union([AgyModelArray, Schema.Struct({ models: maybeModels })])),
);

/**
 * `agy models --json`, in the envelope `agy usage --json` uses
 * (`{ status, command: { data } }`) or bare: `{ models }` or `{ data: { models } }`.
 * A bare list is read as `{ models: [...] }`.
 */
const AgyModelsReport = Schema.Struct({
  models: maybeModels,
  data: AgyModelData,
  command: Schema.optional(Schema.NullOr(Schema.Struct({ data: AgyModelData }))),
});

const decodeAgyModels = Schema.decodeUnknownOption(Schema.fromJsonString(AgyModelsReport));

const isModelArray = Schema.is(AgyModelArray);

const isText = Schema.is(Schema.String);

const listOf = (data: typeof AgyModelsReport.Type.data): AgyModelArray =>
  data === null || data === undefined ? [] : isModelArray(data) ? data : (data.models ?? []);

const firstText = (...values: ReadonlyArray<string | null | undefined>) =>
  values.find((value): value is string => value !== null && value !== undefined && value !== "") ??
  null;

/** Models in JSON output; empty when there is no JSON or its shape is unknown. */
const agyJson = (text: string): ReadonlyArray<ProviderModel> => {
  const start = text.search(/[[{]/);

  if (start < 0) return [];

  const json = text.slice(start);

  const items = Option.match(decodeAgyModels(json.startsWith("[") ? `{"models":${json}}` : json), {
    onNone: (): AgyModelArray => [],
    onSome: (value): AgyModelArray => [
      ...(value.models ?? []),
      ...listOf(value.data),
      ...listOf(value.command?.data),
    ],
  });

  const models = items.flatMap((item): Array<ProviderModel> => {
    if (isText(item)) return [{ id: item, name: null }];

    const id = firstText(item.slug, item.id, item.model, item.modelId, item.name);
    const name = firstText(item.displayName, item.display_name, item.label, item.name);

    return id === null ? [] : [{ id, name: name === id ? null : name }];
  });

  return [...new Map(models.map((model) => [model.id, model])).values()];
};

/** The provider's own list, read with the owner's credential (none needed for OpenRouter). */
export const fetchLive = (provider: Provider, grant: AccessGrant | null) => {
  if (provider === "openrouter-key") return fetchOpenRouter;

  if (grant === null)
    return Effect.fail(new ModelListError({ message: "no credential for this provider" }));

  if (provider === "claude-subscription" && AccessGrant.guards.ClaudeToken(grant))
    return fetchClaude(grant.token);

  if (provider === "anthropic-key" && AccessGrant.guards.ApiKey(grant))
    return fetchAnthropic(grant.key);

  // The catalog the server sends depends on the client version, so pi-ai's bundled list
  // fills in models it leaves out.
  if (provider === "codex-subscription" && AccessGrant.guards.Bearer(grant))
    return fetchCodex(grant.token, grant.accountId).pipe(
      Effect.map((live) => [
        ...live,
        ...catalog(provider).filter((item) => !live.some((model) => model.id === item.id)),
      ]),
    );

  return Effect.fail(new ModelListError({ message: "this provider has no model list here" }));
};
