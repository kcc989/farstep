import {
  DEFAULT_MODELS,
  EMPTY_MODEL_SETTINGS,
  knownModels,
  type ModelEntry,
  type ModelSettings,
  Provider,
} from "@farstep/contract/Credential";
import { Invalid } from "@farstep/contract/Errors";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  GetModelSettings,
  ListProviderModels,
  RefreshProviderModels,
  SaveModelSettings,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { ago, modelName, providerLogo, providerName } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({
  ToggledModel: { provider: Provider, model: Schema.String, on: Schema.Boolean },
  ClickedRemove: { provider: Provider, model: Schema.String },
  ToggledFavorite: { provider: Provider, model: Schema.String, on: Schema.Boolean },
  MovedFavorite: { index: Schema.Number, by: Schema.Literals([-1, 1]) },
  ClickedAdd: { provider: Provider },
  ChangedDraft: { value: Schema.String },
  SubmittedDraft: {},
  PickedModel: { provider: Provider, model: Schema.String },
  ClickedRefresh: { provider: Provider },
  Refreshed: { error: Schema.NullOr(Schema.String) },
  ClosedDraft: {},
  Saved: { error: Schema.NullOr(Schema.String) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const same = (provider: Provider, model: string) => (entry: { provider: string; model: string }) =>
  entry.provider === provider && entry.model === model;

const save = (settings: ModelSettings) =>
  SaveModelSettings.make({ settings }).pipe(
    Command.match({
      onSuccess: () => Message.Saved({ error: null }),
      onFailure: (error) =>
        Message.Saved({ error: error instanceof Invalid ? error.message : "Could not save." }),
    }),
  );

const favoritesOf = (saved: ModelSettings): ReadonlyArray<ModelEntry> => saved.favorites ?? [];

/** The list with one entry moved up (-1) or down (1). */
const moved = (list: ReadonlyArray<ModelEntry>, index: number, by: -1 | 1) => {
  const entry = list[index];

  if (entry === undefined || index + by < 0 || index + by >= list.length) return list;

  return list.toSpliced(index, 1).toSpliced(index + by, 0, entry);
};

/** Settings with one more model shown: a known model that was off comes back on. */
const withModel = (saved: ModelSettings, provider: Provider, model: string): ModelSettings => ({
  ...saved,
  added: knownModels(saved, provider).includes(model)
    ? saved.added
    : [...saved.added, { provider, model }],
  hidden: saved.hidden.filter((entry) => !same(provider, model)(entry)),
});

/** Most rows of the provider's list shown at once; typing narrows it. */
const BROWSE_LIMIT = 60;

const switchButton = (h: H, label: string, on: boolean, disabled: boolean, message: Msg) =>
  h.button
    .class("switch", on && "on")
    .disabled(disabled)
    .attr("type", "button")
    .attr("role", "switch")
    .attr("aria-checked", on ? "true" : "false")
    .attr("aria-label", label)
    .on("click", message)
    .children(h.span.class("switch-knob"));

const starButton = (h: H, provider: Provider, model: string, on: boolean, disabled: boolean) =>
  h.button
    .class("icon-button model-star", on && "on")
    .disabled(disabled)
    .attr("type", "button")
    .attr("aria-pressed", on ? "true" : "false")
    .attr("aria-label", `Favorite ${modelName(model)} (${providerName[provider]})`)
    .attr("title", on ? "Remove from favorites" : "Add to favorites")
    .on("click", Message.ToggledFavorite({ provider, model, on: !on }))
    .children(icon(h, "star", 16));

/** The favorites in the picker's order, each with move and remove buttons. */
const favoritesSection = (h: H, favorites: ReadonlyArray<ModelEntry>, busy: boolean) => {
  const move = (index: number, by: -1 | 1, name: string) =>
    h.button
      .class("icon-button")
      .disabled(busy || index + by < 0 || index + by >= favorites.length)
      .attr("type", "button")
      .attr("aria-label", `Move ${name} ${by === -1 ? "up" : "down"}`)
      .attr("title", by === -1 ? "Move up" : "Move down")
      .on("click", Message.MovedFavorite({ index, by }))
      .children(icon(h, by === -1 ? "chevronUp" : "chevronDown", 16));

  return h.div
    .key("favorites")
    .class("setting")
    .children(
      h.div.children(
        h.h2.class("setting-title").children("Favorites"),
        h.p
          .class("setting-sub")
          .children(
            favorites.length === 0
              ? "Star a model below to show it at the top of the picker."
              : "These show at the top of the picker, in this order.",
          ),
      ),
      favorites.length === 0
        ? null
        : h.div.class("set-list").children(
            favorites.map(({ provider, model }, index) =>
              h.div
                .key(`${provider}|${model}`)
                .class("set-row")
                .children(
                  providerLogo(h, provider, "sm"),
                  h.span.class("set-row-name").children(modelName(model)),
                  h.span.class("set-row-meta").children(providerName[provider]),
                  h.div
                    .class("model-moves")
                    .children(
                      move(index, -1, modelName(model)),
                      move(index, 1, modelName(model)),
                      starButton(h, provider, model, true, busy),
                    ),
                ),
            ),
          ),
    );
};

/** Settings > Account > Models: which models the composer and project pickers offer. */
export const ModelsPage = Html.component({
  name: "ModelsPage",
  model: Schema.Struct({
    /** The provider whose "Add model" field is open. */
    adding: Schema.NullOr(Provider),
    draft: Schema.String,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    saved: { query: GetModelSettings, args: () => ({}) },
    offered: {
      query: ListProviderModels,
      args: ({ model }) => (model.adding === null ? undefined : { provider: model.adding }),
    },
  },
})
  .make({
    init: () => ({ adding: null, draft: "", notice: null }),
    update: {
      ToggledModel: ($, { provider, model, on }) => {
        const saved = AsyncResult.getOrElse($.queries.saved, () => EMPTY_MODEL_SETTINGS);
        const hidden = saved.hidden.filter((entry) => !same(provider, model)(entry));

        return $.evolve({ notice: null }).run(
          save({
            ...saved,
            hidden: on ? hidden : [...hidden, { provider, model }],
            favorites: on
              ? favoritesOf(saved)
              : favoritesOf(saved).filter((entry) => !same(provider, model)(entry)),
          }),
        );
      },
      // A favorite is always in the picker, so a model that was off comes back on.
      ToggledFavorite: ($, { provider, model, on }) => {
        const saved = AsyncResult.getOrElse($.queries.saved, () => EMPTY_MODEL_SETTINGS);
        const others = favoritesOf(saved).filter((entry) => !same(provider, model)(entry));

        return $.evolve({ notice: null }).run(
          save(
            on
              ? {
                  ...withModel(saved, provider, model),
                  favorites: [...others, { provider, model }],
                }
              : { ...saved, favorites: others },
          ),
        );
      },
      MovedFavorite: ($, { index, by }) => {
        const saved = AsyncResult.getOrElse($.queries.saved, () => EMPTY_MODEL_SETTINGS);

        return $.evolve({ notice: null }).run(
          save({ ...saved, favorites: moved(favoritesOf(saved), index, by) }),
        );
      },
      ClickedRemove: ($, { provider, model }) => {
        const saved = AsyncResult.getOrElse($.queries.saved, () => EMPTY_MODEL_SETTINGS);
        const keep = (entry: { provider: string; model: string }) => !same(provider, model)(entry);

        return $.evolve({ notice: null }).run(
          save({
            added: saved.added.filter(keep),
            hidden: saved.hidden.filter(keep),
            favorites: favoritesOf(saved).filter(keep),
          }),
        );
      },
      ClickedAdd: ($, { provider }) => $.evolve({ adding: provider, draft: "", notice: null }),
      ChangedDraft: ($, { value }) => $.evolve({ draft: value }),
      ClosedDraft: ($) => $.evolve({ adding: null, draft: "" }),
      SubmittedDraft: ($) => {
        const provider = $.model.adding;
        const model = $.model.draft.trim();

        if (provider === null || model === "") return $.evolve({ adding: null, draft: "" });

        const saved = AsyncResult.getOrElse($.queries.saved, () => EMPTY_MODEL_SETTINGS);

        return $.evolve({ adding: null, draft: "", notice: null }).run(
          save(withModel(saved, provider, model)),
        );
      },
      // Picking from the provider's list keeps the list open for more picks.
      PickedModel: ($, { provider, model }) => {
        const saved = AsyncResult.getOrElse($.queries.saved, () => EMPTY_MODEL_SETTINGS);

        return $.evolve({ notice: null }).run(save(withModel(saved, provider, model)));
      },
      ClickedRefresh: ($, { provider }) =>
        $.evolve({ notice: null }).run(
          RefreshProviderModels.make({ provider, refresh: true }).pipe(
            Command.match({
              onSuccess: () => Message.Refreshed({ error: null }),
              onFailure: () => Message.Refreshed({ error: "Could not refresh the list." }),
            }),
          ),
        ),
      Refreshed: ($, { error }) => $.evolve({ notice: error }),
      Saved: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const saved = AsyncResult.getOrElse(h.queries.saved, () => EMPTY_MODEL_SETTINGS);
      // Every change writes the whole list, so nothing saves before the list loads.
      const busy = h.isRunning(SaveModelSettings) || !AsyncResult.isSuccess(h.queries.saved);

      /** The provider's own list, filtered by the draft, less the models already listed. */
      const browse = (provider: Provider, known: ReadonlyArray<string>) =>
        AsyncResult.match(h.queries.offered, {
          onInitial: () => h.p.class("setting-sub").children("Loading the provider's models"),
          onFailure: () =>
            h.p.class("setting-sub").children("Could not load the provider's models."),
          onSuccess: ({ value }) => {
            const query = model.draft.trim().toLowerCase();

            const matches = value.models.filter(
              (item) =>
                !known.includes(item.id) &&
                (query === "" ||
                  item.id.toLowerCase().includes(query) ||
                  (item.name ?? "").toLowerCase().includes(query)),
            );

            const checked = ago(value.checkedAt, Date.now());

            const source =
              value.source === "provider"
                ? `${value.models.length} models from ${providerName[provider]}, checked ${checked === "now" ? "just now" : `${checked} ago`}.`
                : `Built-in list: ${providerName[provider]} gave none (${value.note ?? "no list"}).`;

            const refreshing = h.isRunning(RefreshProviderModels);

            return h.div.class("models-browse").children(
              h.div.class("models-browse-head").children(
                h.p
                  .class("setting-sub")
                  .children(
                    matches.length > BROWSE_LIMIT
                      ? `${source} Showing ${BROWSE_LIMIT} of ${matches.length}; type to narrow.`
                      : source,
                  ),
                h.button
                  .class("button button-quiet button-small")
                  .attr("type", "button")
                  .disabled(refreshing)
                  .on("click", Message.ClickedRefresh({ provider }))
                  .children(refreshing ? "Refreshing" : "Refresh"),
              ),
              matches.length === 0
                ? null
                : h.div.class("set-list models-browse-list").children(
                    matches.slice(0, BROWSE_LIMIT).map((item) =>
                      h.div
                        .key(item.id)
                        .class("set-row")
                        .children(
                          h.span.class("set-row-name").children(item.name ?? modelName(item.id)),
                          h.span.class("set-row-meta mono").children(item.id),
                          h.button
                            .class("button button-small")
                            .attr("type", "button")
                            .disabled(busy)
                            .on("click", Message.PickedModel({ provider, model: item.id }))
                            .children("Add"),
                        ),
                    ),
                  ),
            );
          },
        });

      const section = (provider: Provider) => {
        const models = knownModels(saved, provider);
        const shown = models.filter((name) => !saved.hidden.some(same(provider, name)));

        return h.div
          .key(provider)
          .class("setting")
          .children(
            h.div
              .class("setting-head")
              .children(
                h.div
                  .class("models-head")
                  .children(
                    providerLogo(h, provider, "sm"),
                    h.div.children(
                      h.h2.class("setting-title").children(providerName[provider]),
                      h.p
                        .class("setting-sub")
                        .children(`${shown.length} of ${models.length} in the picker`),
                    ),
                  ),
                h.button
                  .class("button")
                  .disabled(busy)
                  .on("click", Message.ClickedAdd({ provider }))
                  .children("Add model"),
              ),
            model.adding === provider
              ? h.form
                  .class("cred-key-row")
                  .on("submit", Message.SubmittedDraft(), { preventDefault: true })
                  .children(
                    h.input
                      .class("mono")
                      .attr("aria-label", `Search or type a model id for ${providerName[provider]}`)
                      .attr("placeholder", "Search, or type a model id")
                      .attr("maxlength", "200")
                      .value(model.draft)
                      .on("input", ({ value }) => Message.ChangedDraft({ value })),
                    h.button
                      .class("button button-quiet")
                      .attr("type", "button")
                      .on("click", Message.ClosedDraft())
                      .children("Cancel"),
                    h.button
                      .class("button button-primary")
                      .attr("type", "submit")
                      .disabled(model.draft.trim() === "")
                      .children("Add"),
                  )
              : null,
            model.adding === provider ? browse(provider, models) : null,
            h.div.class("set-list").children(
              models.map((name) => {
                const on = shown.includes(name);
                const starred = favoritesOf(saved).some(same(provider, name));
                const custom = !DEFAULT_MODELS[provider].includes(name);

                return h.div
                  .key(name)
                  .class("set-row")
                  .children(
                    h.span.class("set-row-name").children(modelName(name)),
                    h.span.class("set-row-meta mono").children(name),
                    custom
                      ? h.button
                          .class("button button-quiet button-small")
                          .disabled(busy)
                          .on("click", Message.ClickedRemove({ provider, model: name }))
                          .children("Remove")
                      : null,
                    starButton(h, provider, name, starred, busy),
                    switchButton(
                      h,
                      `Show ${modelName(name)} in the picker`,
                      on,
                      busy,
                      Message.ToggledModel({ provider, model: name, on: !on }),
                    ),
                  );
              }),
            ),
          );
      };

      return h.section
        .class("page settings-page")
        .children(
          h.div
            .class("page-head")
            .children(
              h.div
                .class("page-head-text")
                .children(
                  h.h1.class("page-title").children("Models"),
                  h.p
                    .class("page-sub")
                    .children(
                      "Choose which models the composer and project pickers offer, and star the ones you use most. Add any model id the provider accepts.",
                    ),
                ),
            ),
          model.notice === null ? null : h.p.class("bad").children(model.notice),
          favoritesSection(h, favoritesOf(saved), busy),
          ...Provider.literals.map(section),
        );
    },
  })
  .pipe(
    Component.provide([
      GetModelSettings.layer,
      ListProviderModels.layer,
      RefreshProviderModels.layer,
      SaveModelSettings.layer,
    ]),
  );
