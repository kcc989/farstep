import type { Preview } from "@farstep/contract/Checks";
import { PreviewKey, PreviewKeyKind } from "@farstep/contract/Cloudflare";
import { Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { DeletePreviewKey, GetPreview, ListPreviewKeys, SavePreviewKey } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { segments } from "../ui/Settings.ts";

/**
 * Previews: a change runs at an address of its own before the merge. `ChangePreview` is the
 * line on a change's card; `PreviewKeys` is the part of a project's Environment page with the test
 * keys that previews get.
 */

/** What the line says under its name: the commit that runs, and if it is the newest. */
const hintOf = ({ state, sha, head, addresses, left }: Preview) => {
  const runs = sha.slice(0, 7);
  const newest = head?.slice(0, 7) ?? "the newest commit";

  const deploy = {
    building: `Deploying ${newest}`,
    failed: `The deploy of ${newest} failed`,
    ready: "",
    none: "",
  }[state];

  if (addresses.length === 0) return deploy;

  // A server from before `head` says only by the state that an older commit runs.
  const current = head === undefined ? state === "ready" : head === sha;

  return [
    current
      ? `Runs ${runs}${head === undefined ? "" : ", the newest commit"}`
      : `Out of date: runs ${runs}`,
    current || deploy !== "" || head === undefined ? deploy : `The newest commit is ${newest}`,
    left.length > 0 ? `Without ${left.join(", ")}` : "",
  ]
    .filter((part) => part !== "")
    .join(". ");
};

export const ChangePreview = Html.component({
  name: "ChangePreview",
  props: Schema.Struct({ threadId: Schema.String, repository: Schema.String }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Noop: {} }),
  queries: {
    preview: {
      query: GetPreview,
      args: ({ props }) => ({
        threadId: ThreadId.make(props.threadId),
        repository: props.repository,
      }),
    },
  },
})
  .make({
    init: () => ({}),
    update: { Noop: ($) => $.model },
    view: (h) => {
      const preview = AsyncResult.getOrElse(h.queries.preview, () => null);

      if (preview === null) return h.div.attr("hidden", "");

      // Most repositories deploy nothing: then there is nothing to say.
      if (preview.state === "none" && preview.addresses.length === 0)
        return preview.note === null
          ? h.div.attr("hidden", "")
          : h.p.class("change-base").children(preview.note);

      return h.div.class("pr-autofix").children(
        h.div
          .class("pr-autofix-text")
          .children(
            h.span.class("pr-autofix-label").children("Preview"),
            h.span
              .class("pr-autofix-hint", preview.state === "failed" && "danger")
              .children(hintOf(preview)),
          ),
        h.div.class("preview-open").children(
          preview.addresses.map((address, index) =>
            h.a
              .key(address)
              .class("button button-small")
              .attr("href", address)
              .attr("target", "_blank")
              .attr("rel", "noreferrer")
              .attr("title", address)
              .children(
                preview.addresses.length === 1 ? "Open" : `Open ${index + 1}`,
                icon(h, "external", 12),
              ),
          ),
        ),
      );
    },
  })
  .pipe(Component.provide([GetPreview.layer]));

const Message = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClickedCancel: {},
  ClickedRemove: { name: Schema.String },
  ChangedName: { value: Schema.String },
  ChangedValue: { value: Schema.String },
  ChangedLimit: { value: Schema.String },
  PickedKind: { kind: PreviewKeyKind },
  Submitted: {},
  Saved: {},
  Removed: {},
  Failed: { error: Schema.String },
});

const Draft = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  kind: PreviewKeyKind,
  limit: Schema.String,
});

const EMPTY: typeof Draft.Type = { name: "", value: "", kind: "value", limit: "2" };

const about = (key: PreviewKey) =>
  key.kind === "openrouter"
    ? `A new OpenRouter key for each preview, at most $${key.limitUsd ?? 0}`
    : "The same test key for every preview";

export const PreviewKeys = Html.component({
  name: "PreviewKeys",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    draft: Schema.NullOr(Draft),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    keys: {
      query: ListPreviewKeys,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ draft: null, notice: null }),
    update: {
      ClickedAdd: ($) => $.evolve({ draft: EMPTY, notice: null }),
      ClickedCancel: ($) => $.evolve({ draft: null, notice: null }),
      ChangedName: ($, { value }) =>
        $.model.draft === null ? $.model : $.evolve({ draft: { ...$.model.draft, name: value } }),
      ChangedValue: ($, { value }) =>
        $.model.draft === null ? $.model : $.evolve({ draft: { ...$.model.draft, value } }),
      ChangedLimit: ($, { value }) =>
        $.model.draft === null ? $.model : $.evolve({ draft: { ...$.model.draft, limit: value } }),
      PickedKind: ($, { kind }) =>
        $.model.draft === null ? $.model : $.evolve({ draft: { ...$.model.draft, kind } }),
      Submitted: ($) => {
        const { draft } = $.model;

        if (draft === null) return $.model;

        const limit = Number(draft.limit);

        return $.evolve({ notice: null }).run(
          SavePreviewKey.make({
            projectId: ProjectId.make($.props.projectId),
            name: draft.name.trim(),
            kind: draft.kind,
            value: draft.value,
            limitUsd: draft.kind === "openrouter" && Number.isFinite(limit) ? limit : null,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved(),
              onFailure: (error) =>
                Message.Failed({
                  error: error instanceof Invalid ? error.message : "Not saved. Try again.",
                }),
            }),
          ),
        );
      },
      ClickedRemove: ($, { name }) =>
        $.evolve({ notice: null }).run(
          DeletePreviewKey.make({ projectId: ProjectId.make($.props.projectId), name }).pipe(
            Command.match({
              onSuccess: () => Message.Removed(),
              onFailure: () => Message.Failed({ error: "Not removed. Try again." }),
            }),
          ),
        ),
      Saved: ($) => $.evolve({ draft: null }),
      Removed: ($) => $.model,
      Failed: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, { draft, notice }) => {
      const keys = AsyncResult.getOrElse(h.queries.keys, (): ReadonlyArray<PreviewKey> => []);
      const saving = h.isRunning(SavePreviewKey);

      const form =
        draft === null
          ? null
          : h.form
              .class("github-form")
              .on("submit", Message.Submitted(), { preventDefault: true })
              .children(
                segments(
                  h,
                  "Kind of key",
                  [
                    ["value", "One test key"],
                    ["openrouter", "OpenRouter, with a limit"],
                  ],
                  draft.kind,
                  (kind) => Message.PickedKind({ kind }),
                ),
                h.p
                  .class("setting-sub")
                  .children(
                    draft.kind === "openrouter"
                      ? "Farstep makes a key for each preview from your OpenRouter management key, and deletes it with the preview."
                      : "All previews get this key. Set a low spending limit on it at the provider.",
                  ),
                h.label.class("field").children(
                  h.span.class("field-label small").children("Name of the secret"),
                  h.input
                    .class("mono")
                    .attr("autocomplete", "off")
                    .attr("spellcheck", "false")
                    .attr("placeholder", "OPENROUTER_KEY")
                    .value(draft.name)
                    .on("input", ({ value }) => Message.ChangedName({ value })),
                ),
                h.label.class("field").children(
                  h.span
                    .class("field-label small")
                    .children(draft.kind === "openrouter" ? "Management key" : "Test key"),
                  h.input
                    .class("mono")
                    .attr("type", "password")
                    .attr("autocomplete", "off")
                    .value(draft.value)
                    .on("input", ({ value }) => Message.ChangedValue({ value })),
                ),
                draft.kind === "openrouter"
                  ? h.label.class("field").children(
                      h.span
                        .class("field-label small")
                        .children("Limit per preview, in US dollars"),
                      h.input
                        .attr("inputmode", "decimal")
                        .value(draft.limit)
                        .on("input", ({ value }) => Message.ChangedLimit({ value })),
                    )
                  : null,
                h.div.class("button-row").children(
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(saving)
                    .children(saving ? "Saving" : "Save"),
                  h.button
                    .class("button button-quiet")
                    .attr("type", "button")
                    .on("click", Message.ClickedCancel())
                    .children("Cancel"),
                ),
              );

      return h.div.class("setting").children(
        h.h2.class("setting-title").children("Previews"),
        h.p
          .class("setting-sub")
          .children(
            "Each open change runs at an address of its own, with empty storage and never the data or keys of production. Anyone who has the address can open it. It goes away when the change closes.",
          ),
        keys.length === 0
          ? AsyncResult.isInitial(h.queries.keys)
            ? h.p.class("setting-sub").children("Loading")
            : null
          : h.div.class("set-list").children(
              keys.map((key) =>
                h.div
                  .key(key.name)
                  .class("deploy-row")
                  .children(
                    h.div
                      .class("deploy-main")
                      .children(
                        h.span.class("set-row-name mono").children(key.name),
                        h.span.class("deploy-state").children(about(key)),
                      ),
                    h.button
                      .class("button button-quiet button-small")
                      .attr("type", "button")
                      .attr("aria-label", `Remove ${key.name}`)
                      .on("click", Message.ClickedRemove({ name: key.name }))
                      .children("Remove"),
                  ),
              ),
            ),
        form ??
          h.div
            .class("button-row")
            .children(
              h.button
                .class("button")
                .attr("type", "button")
                .on("click", Message.ClickedAdd())
                .children("Add a test key"),
            ),
        notice === null ? null : h.p.class("bad").attr("role", "alert").children(notice),
      );
    },
  })
  .pipe(Component.provide([ListPreviewKeys.layer, SavePreviewKey.layer, DeletePreviewKey.layer]));
