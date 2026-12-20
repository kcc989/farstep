import { Invalid } from "@farstep/contract/Errors";
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_LIMIT,
  ResponseStyle,
  STYLE_HINT,
  STYLE_LABEL,
} from "@farstep/contract/Preferences";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetPreferences, SavePreferences } from "../client/Rpc.ts";

const Message = UiSchema.TaggedEnum({
  ChangedInstructions: { value: Schema.String },
  PickedStyle: { style: ResponseStyle },
  ClickedSave: {},
  Saved: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },
});

/** Settings > Account > Preferences: what every agent should know about the owner. */
export const PreferencesPage = Html.component({
  name: "PreferencesPage",
  model: Schema.Struct({
    /** Edits not saved yet; null shows the saved values. */
    instructions: Schema.NullOr(Schema.String),
    style: Schema.NullOr(ResponseStyle),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { saved: { query: GetPreferences, args: () => ({}) } },
})
  .make({
    init: () => ({ instructions: null, style: null, notice: null }),
    update: {
      ChangedInstructions: ($, { value }) => $.evolve({ instructions: value, notice: null }),
      PickedStyle: ($, { style }) => $.evolve({ style, notice: null }),
      ClickedSave: ($) => {
        const saved = AsyncResult.getOrElse($.queries.saved, () => DEFAULT_PREFERENCES);

        return $.run(
          SavePreferences.make({
            preferences: {
              instructions: $.model.instructions ?? saved.instructions,
              style: $.model.style ?? saved.style,
            },
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true, error: null }),
              onFailure: (error) =>
                Message.Saved({
                  ok: false,
                  error: error instanceof Invalid ? error.message : "Could not save.",
                }),
            }),
          ),
        );
      },
      Saved: ($, { ok, error }) =>
        ok
          ? $.evolve({ instructions: null, style: null, notice: "Saved" })
          : $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const saved = AsyncResult.getOrElse(h.queries.saved, () => DEFAULT_PREFERENCES);
      const instructions = model.instructions ?? saved.instructions;
      const style = model.style ?? saved.style;
      const dirty = model.instructions !== null || model.style !== null;

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Preferences"),
                h.p
                  .class("page-sub")
                  .children("Every agent in every project and chat reads these before it answers."),
              ),
          ),
        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("About you"),
                h.p
                  .class("setting-sub")
                  .children(
                    "What should agents know about you, and how do you want answers? For example your role, the language to write in, or rules to always follow.",
                  ),
              ),
            ),
          h.textarea
            .class("ctx-textarea")
            .attr("rows", "8")
            .attr("aria-label", "About you")
            .attr("maxlength", String(PREFERENCES_LIMIT))
            .value(instructions)
            .on("input", ({ value }) => Message.ChangedInstructions({ value })),
        ),
        h.div.class("setting").children(
          h.div
            .class("setting-head")
            .children(
              h.div.children(
                h.h2.class("setting-title").children("Response style"),
                h.p.class("setting-sub").children(STYLE_HINT[style]),
              ),
            ),
          h.div
            .class("segmented")
            .attr("role", "radiogroup")
            .attr("aria-label", "Response style")
            .children(
              ResponseStyle.literals.map((value) =>
                h.button
                  .key(value)
                  .class("segment", style === value && "selected")
                  .attr("role", "radio")
                  .attr("aria-checked", style === value ? "true" : "false")
                  .on("click", Message.PickedStyle({ style: value }))
                  .children(STYLE_LABEL[value]),
              ),
            ),
        ),
        h.div.class("button-row end").children(
          model.notice === null ? null : h.span.class("save-notice").children(model.notice),
          h.button
            .class("button button-primary")
            .disabled(!dirty || h.isRunning(SavePreferences))
            .on("click", Message.ClickedSave())
            .children("Save"),
        ),
      );
    },
  })
  .pipe(Component.provide([GetPreferences.layer, SavePreferences.layer]));
