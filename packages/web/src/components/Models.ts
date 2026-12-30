import {
  ClaudeChats,
  type Credential,
  EMPTY_MODEL_SETTINGS,
  FRONT_MODELS,
  groupModels,
  guessProvider,
  type ListedModel,
  ModelEntry,
  modelKey,
  modelList,
  type ModelSettings,
  type Provider,
  type ProviderModels,
  RUN_ORDER,
  withList,
} from "@farstep/contract/Credential";
import { Invalid } from "@farstep/contract/Errors";
import { CredentialId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  GetModelSettings,
  ListCredentials,
  ListProviderModels,
  ListTeamCredentials,
  RefreshProviderModels,
  SaveModelSettings,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { type Children, segments, settingsRow, settingsSection } from "../ui/Settings.ts";
import { modelName, providerLogo, providerName } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClosedAdd: {},
  ChangedDraft: { value: Schema.String },
  /** One model, by the id each provider has for it. */
  Added: { runs: Schema.Array(ModelEntry) },
  Removed: { key: Schema.String },
  /** Puts one model where another is; the models between them close up. */
  Moved: { key: Schema.String, to: Schema.String },
  DraggedOver: { key: Schema.NullOr(Schema.String) },
  PickedClaudeChats: { chats: ClaudeChats },
  /** The sign-ins that take over at a usage limit, in their order. */
  ChangedFallbacks: { ids: Schema.Array(CredentialId) },
  ClickedRefresh: { providers: Schema.Array(Schema.String) },
  Refreshed: { error: Schema.NullOr(Schema.String) },
  Saved: { error: Schema.NullOr(Schema.String) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/** The type of a dragged row, so that a file or a text dropped here does nothing. */
const MODEL_TYPE = "application/x-farstep-model";

/** Most search results shown at once; typing narrows them. */
const RESULT_LIMIT = 60;

const save = (settings: ModelSettings) =>
  SaveModelSettings.make({ settings }).pipe(
    Command.match({
      onSuccess: () => Message.Saved({ error: null }),
      onFailure: (error) =>
        Message.Saved({ error: error instanceof Invalid ? error.message : "Could not save." }),
    }),
  );

const savedOf = (result: AsyncResult.AsyncResult<ModelSettings, unknown>) =>
  AsyncResult.getOrElse(result, () => EMPTY_MODEL_SETTINGS);

type Credentials = AsyncResult.AsyncResult<ReadonlyArray<Credential>, unknown>;

const listOf = (result: Credentials) =>
  AsyncResult.getOrElse(result, (): ReadonlyArray<Credential> => []);

/** The list with one model put where another is. */
const moved = (list: ReadonlyArray<ListedModel>, key: string, to: string) => {
  const from = list.findIndex((item) => item.key === key);
  const at = list.findIndex((item) => item.key === to);
  const item = list[from];

  return item === undefined || at === -1 ? list : list.toSpliced(from, 1).toSpliced(at, 0, item);
};

/** Reads a provider's own list, only while the search is open and the provider is connected. */
const offeredBy = (provider: Provider) => ({
  query: ListProviderModels,
  args: ({
    model,
    queries,
  }: {
    readonly model: { readonly adding: boolean };
    readonly queries: { readonly credentials: Credentials; readonly team: Credentials };
  }) =>
    model.adding &&
    [...listOf(queries.credentials), ...listOf(queries.team)].some(
      (item) => item.provider === provider,
    )
      ? { provider }
      : undefined,
});

/** Why a model cannot run now, or only in some places; null when there is nothing to say. */
const limitOf = (
  { runs }: ListedModel,
  own: ReadonlyArray<Credential>,
  team: ReadonlyArray<Credential>,
) => {
  const mine = own.filter((item) => runs.some((run) => run.provider === item.provider));

  if (mine.some((item) => item.status !== "failed")) return null;

  if (mine[0] !== undefined) return `${providerName[mine[0].provider]} needs a new sign-in`;

  return team.some((item) => runs.some((run) => run.provider === item.provider))
    ? "Shared projects only"
    : null;
};

const iconButton = (
  h: H,
  glyph: "chevronUp" | "chevronDown" | "close",
  label: string,
  message: Msg | null,
) => {
  const button = h.button
    .class("icon-button")
    .disabled(message === null)
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("title", label);

  return (message === null ? button : button.on("click", message)).children(icon(h, glyph, 16));
};

const CHATS_LABEL: Record<ClaudeChats, string> = {
  key: "API key",
  subscription: "Subscription",
};

const CHATS_SUB: Record<ClaudeChats, string> = {
  key: "Chats answer faster and use API credits. Threads that work on code use your subscription.",
  subscription:
    "Claude always uses your subscription, with no API credits. Chats take longer to start.",
};

/** Only shown with both Claude sign-ins: the one place where the difference costs money. */
const claudeChatsSetting = (h: H, chats: ClaudeChats, loaded: boolean) =>
  settingsRow(
    h,
    { label: "Runs on", sub: CHATS_SUB[chats] },
    loaded
      ? segments(
          h,
          "Claude in chats",
          ClaudeChats.literals.map((value) => [value, CHATS_LABEL[value]] as const),
          chats,
          (value) => Message.PickedClaudeChats({ chats: value }),
        )
      : null,
  );

/** The sign-ins that take over when a plan is used up. With one sign-in there is nothing to choose. */
const fallbackSetting = (
  h: H,
  own: ReadonlyArray<Credential>,
  saved: ReadonlyArray<CredentialId>,
) => {
  const order = saved.flatMap((id) => own.find((item) => item.id === id) ?? []);
  const others = own.filter((item) => !order.includes(item));
  const ids = order.map(({ id }) => id);

  const nameOf = ({ label, provider }: Credential) =>
    own.filter((item) => item.provider === provider).length > 1
      ? `${providerName[provider]}, ${label}`
      : providerName[provider];

  const swapped = (from: number, to: number) => {
    const id = ids[from];

    return id === undefined || ids[to] === undefined
      ? null
      : Message.ChangedFallbacks({ ids: ids.toSpliced(from, 1).toSpliced(to, 0, id) });
  };

  const row = (item: Credential, ...controls: Children<Msg, never>) =>
    h.div
      .key(item.id)
      .class("set-row fallback-row")
      .children(
        providerLogo(h, item.provider, "sm"),
        h.span.class("set-row-name").children(nameOf(item)),
        item.status === "failed"
          ? h.span.class("set-row-meta").children("Needs a new sign-in")
          : item.provider.endsWith("-key")
            ? h.span.class("set-row-meta").children("Costs API credits")
            : null,
        ...controls,
      );

  return settingsSection(
    h,
    "At a usage limit",
    h.p
      .class("setting-sub")
      .children(
        order.length === 0
          ? "Work waits until the limit resets. Add a sign-in to go on with it at once."
          : "Work goes on with the first of these that is not used up, and comes back when the limit resets. It keeps the same model if it can.",
      ),
    h.div.class("set-list").children(
      ...order.map((item, index) =>
        row(
          item,
          h.div
            .class("model-moves")
            .children(
              iconButton(h, "chevronUp", `Move ${nameOf(item)} up`, swapped(index, index - 1)),
              iconButton(h, "chevronDown", `Move ${nameOf(item)} down`, swapped(index, index + 1)),
              iconButton(
                h,
                "close",
                `Do not use ${nameOf(item)} at a usage limit`,
                Message.ChangedFallbacks({ ids: ids.filter((id) => id !== item.id) }),
              ),
            ),
        ),
      ),
      ...others.map((item) =>
        row(
          item,
          h.button
            .class("button button-small")
            .attr("type", "button")
            .attr("aria-label", `Use ${nameOf(item)} at a usage limit`)
            .on("click", Message.ChangedFallbacks({ ids: [...ids, item.id] }))
            .children("Add"),
        ),
      ),
    ),
  );
};

/** Settings > Models: the one list of models that every picker offers. */
export const ModelsPage = Html.component({
  name: "ModelsPage",
  model: Schema.Struct({
    adding: Schema.Boolean,
    draft: Schema.String,
    /** The model under a dragged one. */
    over: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    saved: { query: GetModelSettings, args: () => ({}) },
    credentials: { query: ListCredentials, args: () => ({}) },
    team: { query: ListTeamCredentials, args: () => ({}) },
    claude: offeredBy("claude-subscription"),
    codex: offeredBy("codex-subscription"),
    antigravity: offeredBy("antigravity-subscription"),
    anthropic: offeredBy("anthropic-key"),
    openrouter: offeredBy("openrouter-key"),
  },
})
  .make({
    init: () => ({ adding: false, draft: "", over: null, notice: null }),
    update: {
      ClickedAdd: ($) => $.evolve({ adding: true, draft: "", notice: null }),
      ClosedAdd: ($) => $.evolve({ adding: false, draft: "" }),
      ChangedDraft: ($, { value }) => $.evolve({ draft: value }),
      // The search stays open for more.
      Added: ($, { runs }) => {
        const saved = savedOf($.queries.saved);
        const list = [...modelList(saved), ...groupModels(runs)];

        return $.evolve({ notice: null }).run(save(withList(saved, list)));
      },
      Removed: ($, { key }) => {
        const saved = savedOf($.queries.saved);
        const list = modelList(saved).filter((item) => item.key !== key);

        return $.evolve({ notice: null }).run(save(withList(saved, list)));
      },
      Moved: ($, { key, to }) => {
        if (key === to) return $.evolve({ over: null });

        const saved = savedOf($.queries.saved);

        return $.evolve({ over: null, notice: null }).run(
          save(withList(saved, moved(modelList(saved), key, to))),
        );
      },
      DraggedOver: ($, { key }) => $.evolve({ over: key }),
      PickedClaudeChats: ($, { chats }) =>
        $.evolve({ notice: null }).run(save({ ...savedOf($.queries.saved), claudeChats: chats })),
      ChangedFallbacks: ($, { ids }) =>
        $.evolve({ notice: null }).run(save({ ...savedOf($.queries.saved), fallbacks: ids })),
      ClickedRefresh: ($, { providers }) =>
        $.evolve({ notice: null }).run(
          ...RUN_ORDER.filter((provider) => providers.includes(provider)).map((provider) =>
            RefreshProviderModels.make({ provider, refresh: true }).pipe(
              Command.match({
                onSuccess: () => Message.Refreshed({ error: null }),
                onFailure: () =>
                  Message.Refreshed({
                    error: `Could not read the models of ${providerName[provider]}.`,
                  }),
              }),
            ),
          ),
        ),
      Refreshed: ($, { error }) => (error === null ? $.model : $.evolve({ notice: error })),
      Saved: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const saved = savedOf(h.queries.saved);
      const own = listOf(h.queries.credentials);
      const team = listOf(h.queries.team);
      const connected = [...own, ...team];
      const has = (provider: Provider) => connected.some((item) => item.provider === provider);

      const loaded =
        AsyncResult.isSuccess(h.queries.saved) && AsyncResult.isSuccess(h.queries.credentials);

      const all = modelList(saved);

      // A model that no sign-in here runs keeps its place, but there is nothing to pick.
      const list = all.filter((item) => item.runs.some((run) => has(run.provider)));

      const row = (item: ListedModel, index: number) => {
        const run = item.runs.find((entry) => has(entry.provider)) ?? item.runs[0];
        const name = modelName(run?.model ?? item.key);
        const limit = limitOf(item, own, team);
        const before = list[index - 1];
        const after = list[index + 1];

        return h.div
          .key(item.key)
          .class("set-row model-row", model.over === item.key && "model-row-over")
          .draggable({ [MODEL_TYPE]: item.key }, { effectAllowed: "move" })
          .dropTarget({ accepts: [MODEL_TYPE], dropEffect: "move" })
          .on("dragenter", Message.DraggedOver({ key: item.key }))
          .on("dragleave", Message.DraggedOver({ key: null }))
          .on("drop", ({ data }) =>
            Message.Moved({ key: data[MODEL_TYPE] ?? item.key, to: item.key }),
          )
          .children(
            h.span
              .class("model-grip")
              .attr("aria-hidden", "true")
              .children(icon(h, "grip", 16)),
            run === undefined ? null : providerLogo(h, run.provider, "sm"),
            h.span
              .class("set-row-name")
              .attr("title", run?.model ?? item.key)
              .children(name),
            limit === null ? null : h.span.class("set-row-meta").children(limit),
            h.div
              .class("model-moves")
              .children(
                iconButton(
                  h,
                  "chevronUp",
                  `Move ${name} up`,
                  before === undefined ? null : Message.Moved({ key: item.key, to: before.key }),
                ),
                iconButton(
                  h,
                  "chevronDown",
                  `Move ${name} down`,
                  after === undefined ? null : Message.Moved({ key: item.key, to: after.key }),
                ),
                iconButton(h, "close", `Remove ${name}`, Message.Removed({ key: item.key })),
              ),
          );
      };

      const search = () => {
        const sources: Record<Provider, AsyncResult.AsyncResult<ProviderModels, unknown>> = {
          "claude-subscription": h.queries.claude,
          "codex-subscription": h.queries.codex,
          "antigravity-subscription": h.queries.antigravity,
          "anthropic-key": h.queries.anthropic,
          "openrouter-key": h.queries.openrouter,
        };

        const providers = RUN_ORDER.filter(has);

        const read = providers.map((provider) => ({
          provider,
          loading: AsyncResult.isInitial(sources[provider]),
          offered: AsyncResult.getOrElse(sources[provider], () => null),
        }));

        const draft = model.draft.trim();
        const query = draft.toLowerCase();

        const entries = read.flatMap(({ provider, offered }) =>
          (offered?.models ?? []).map((item) => ({
            provider,
            model: item.id,
            name: item.name ?? "",
          })),
        );

        // Searched by id, by the provider's name for it, and by the name shown here.
        const found = new Set(
          entries
            .filter((entry) =>
              [entry.model, entry.name, modelName(entry.model)].some((text) =>
                text.toLowerCase().includes(query),
              ),
            )
            .map((entry) => modelKey(entry.model)),
        );

        const matches = groupModels(
          entries.map(({ provider, model: id }): ModelEntry => ({ provider, model: id })),
        ).filter((item) => found.has(item.key) && !all.some((listed) => listed.key === item.key));

        const guess = guessProvider(draft);

        // A Claude id is for either Claude sign-in.
        const typedOn = has(guess)
          ? guess
          : guess === "claude-subscription" && has("anthropic-key")
            ? "anthropic-key"
            : null;

        const typed =
          draft === "" ||
          typedOn === null ||
          matches.length > 0 ||
          all.some((item) => item.key === modelKey(draft))
            ? null
            : { provider: typedOn, model: draft };

        const first = matches[0]?.runs ?? (typed === null ? null : [typed]);
        const loading = read.some((item) => item.loading);

        const missing = read
          .filter((item) => !item.loading && item.offered?.source !== "provider")
          .map(({ provider }) => providerName[provider]);

        const refreshing = h.isRunning(RefreshProviderModels);

        const status = loading
          ? "Loading models"
          : matches.length > RESULT_LIMIT
            ? `Showing ${RESULT_LIMIT} of ${matches.length}. Type to narrow.`
            : matches.length > 0
              ? `${matches.length} ${matches.length === 1 ? "model" : "models"} to add.`
              : typed !== null
                ? "No provider lists this id. You can still add it."
                : draft === ""
                  ? "Every model is in your list."
                  : all.some((item) => item.key === modelKey(draft))
                    ? "This model is in your list."
                    : "No model matches.";

        const result = (key: string, name: string, meta: string, runs: ListedModel["runs"]) =>
          h.div
            .key(key)
            .class("set-row")
            .children(
              runs[0] === undefined ? null : providerLogo(h, runs[0].provider, "sm"),
              h.span.class("set-row-name").children(name),
              h.span.class("set-row-meta mono").children(meta),
              h.button
                .class("button button-small")
                .attr("type", "button")
                .attr("aria-label", `Add ${name}`)
                .on("click", Message.Added({ runs }))
                .children("Add"),
            );

        return h.div
          .key("search")
          .class("models-browse")
          .children(
            h.form
              .class("cred-key-row")
              .on(
                "submit",
                first === null
                  ? Message.ChangedDraft({ value: model.draft })
                  : Message.Added({ runs: first }),
                { preventDefault: true },
              )
              .children(
                h.input
                  .attr("aria-label", "Search models")
                  .attr("placeholder", "Search all your providers, or type a model id")
                  .attr("maxlength", "200")
                  .value(model.draft)
                  .on("input", ({ value }) => Message.ChangedDraft({ value })),
                h.button
                  .class("button")
                  .attr("type", "button")
                  .on("click", Message.ClosedAdd())
                  .children("Done"),
              ),
            h.div.class("models-browse-head").children(
              h.p
                .class("setting-sub")
                .attr("role", "status")
                .children(
                  missing.length === 0
                    ? status
                    : `${status} Could not read the full list of ${missing.join(" and ")}.`,
                ),
              h.button
                .class("button button-quiet button-small")
                .attr("type", "button")
                .disabled(refreshing)
                .on("click", Message.ClickedRefresh({ providers }))
                .children(refreshing ? "Refreshing" : "Refresh"),
            ),
            matches.length === 0 && typed === null
              ? null
              : h.div
                  .class("set-list models-browse-list")
                  .children(
                    typed === null
                      ? null
                      : result("typed", modelName(typed.model), typed.model, [typed]),
                    ...matches
                      .slice(0, RESULT_LIMIT)
                      .map((item) =>
                        result(
                          item.key,
                          modelName(item.runs[0]?.model ?? item.key),
                          item.runs[0]?.model ?? item.key,
                          item.runs,
                        ),
                      ),
                  ),
          );
      };

      const front = list.slice(0, FRONT_MODELS);
      const more = list.slice(FRONT_MODELS);

      const bothClaudes = (["claude-subscription", "anthropic-key"] as const).every((provider) =>
        own.some((item) => item.provider === provider),
      );

      return h.div.class("st-page").children(
        h.section.class("st-section").children(
          h.div
            .class("st-head")
            .children(
              h.h2.class("st-title").children("Model list"),
              connected.length === 0 || model.adding
                ? null
                : h.button
                    .class("button button-small")
                    .attr("type", "button")
                    .disabled(!loaded)
                    .on("click", Message.ClickedAdd())
                    .children("Add model"),
            ),
          model.notice === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(model.notice),
          model.adding ? search() : null,
          !loaded
            ? h.p.key("loading").class("setting-sub").children("Loading your models")
            : connected.length === 0
              ? h.p
                  .key("none")
                  .class("setting-sub")
                  .children("Connect an account above to choose its models.")
              : list.length === 0
                ? h.p
                    .key("empty")
                    .class("setting-sub")
                    .children("Your list is empty. Add a model to use one.")
                : h.div
                    .key("list")
                    .class("set-list")
                    .children(
                      ...front.map(row),
                      more.length === 0
                        ? null
                        : h.div.key("more").class("model-rows-more").children("Under More models"),
                      ...more.map((item, index) => row(item, FRONT_MODELS + index)),
                    ),
        ),
        bothClaudes
          ? settingsSection(
              h,
              "Claude in chats",
              claudeChatsSetting(h, saved.claudeChats ?? "key", loaded),
            )
          : null,
        loaded && own.length > 1 ? fallbackSetting(h, own, saved.fallbacks ?? []) : null,
      );
    },
  })
  .pipe(
    Component.provide([
      GetModelSettings.layer,
      ListCredentials.layer,
      ListProviderModels.layer,
      ListTeamCredentials.layer,
      RefreshProviderModels.layer,
      SaveModelSettings.layer,
    ]),
  );
