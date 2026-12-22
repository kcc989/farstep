import { Invalid } from "@farstep/contract/Errors";
import {
  DEFAULT_PREFERENCES,
  type Preferences,
  PREFERENCES_LIMIT,
  ResponseStyle,
  STYLE_LABEL,
} from "@farstep/contract/Preferences";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetPreferences, SavePreferences } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { segments, settingsSection } from "../ui/Settings.ts";

const Message = UiSchema.TaggedEnum({
  ChangedInstructions: { value: Schema.String },
  /** The typing stopped, if no edit came after this one. */
  Paused: { edit: Schema.Number },
  LeftInstructions: {},
  ClickedStarter: { text: Schema.String },
  PickedStyle: { style: ResponseStyle },
  Saved: { edit: Schema.Number, error: Schema.NullOr(Schema.String) },
});

const PAUSE = "600 millis";

const Pause = Command.make("farstep/PreferencesPause", {}, () => Effect.sleep(PAUSE));

/** Lines to start from, for the person who does not know what to write. */
const STARTERS = [
  "I write TypeScript",
  "Use simple English",
  "Show me the plan first",
  "Keep pull requests small",
];

const QUESTION = "Why did the deploy fail?";

/** The same answer in each style, so that the choice shows what it does. */
const SAMPLE: Record<ResponseStyle, string> = {
  normal:
    "The build ran out of memory while it bundled the docs site. I raised the limit to 8 GB and started the deploy again. It passed.",
  concise: "Out of memory in the docs build. Raised the limit to 8 GB. The deploy passed.",
  explanatory:
    "The build ran out of memory while it bundled the docs site. Bundlers keep every page in memory at once, and the docs doubled last week. I raised the limit to 8 GB, because splitting the build would take longer than it saves. The deploy passed.",
  formal:
    "The deployment failed because the build exceeded its memory limit while bundling the documentation site. I have increased the limit to 8 GB and repeated the deployment, which completed successfully.",
  learning:
    "The build ran out of memory while it bundled the docs site. To find this yourself, look for “heap out of memory” near the end of the log. I raised the limit to 8 GB and the deploy passed. One part is left for you: set the same limit in the test job.",
};

const savedOf = (result: AsyncResult.AsyncResult<Preferences, unknown>) =>
  AsyncResult.getOrElse(result, () => DEFAULT_PREFERENCES);

const save = (preferences: Preferences, edit: number) =>
  SavePreferences.make({ preferences }).pipe(
    Command.match({
      onSuccess: () => Message.Saved({ edit, error: null }),
      onFailure: (error) =>
        Message.Saved({
          edit,
          error: error instanceof Invalid ? error.message : "Could not save. Try again.",
        }),
    }),
  );

/** Settings > Preferences: what every agent should know about the owner. Saves by itself. */
export const PreferencesPage = Html.component({
  name: "PreferencesPage",
  model: Schema.Struct({
    /** Edits not saved yet; null shows the saved values. */
    instructions: Schema.NullOr(Schema.String),
    style: Schema.NullOr(ResponseStyle),
    /** Counts the edits, so that an old save does not drop a newer edit. */
    edit: Schema.Number,
    notice: Schema.NullOr(Schema.String),
    failed: Schema.Boolean,
  }),
  message: Message,
  queries: { saved: { query: GetPreferences, args: () => ({}) } },
})
  .make({
    init: () => ({ instructions: null, style: null, edit: 0, notice: null, failed: false }),
    update: {
      ChangedInstructions: ($, { value }) => {
        const edit = $.model.edit + 1;

        return $.evolve({ instructions: value, edit, notice: null, failed: false }).run(
          Pause.make({}).pipe(Command.map(() => Message.Paused({ edit }))),
        );
      },
      Paused: ($, { edit }) =>
        edit === $.model.edit && $.model.instructions !== null
          ? $.run(
              save(
                {
                  instructions: $.model.instructions,
                  style: $.model.style ?? savedOf($.queries.saved).style,
                },
                edit,
              ),
            )
          : $.model,
      LeftInstructions: ($) =>
        $.model.instructions === null
          ? $.model
          : $.run(
              save(
                {
                  instructions: $.model.instructions,
                  style: $.model.style ?? savedOf($.queries.saved).style,
                },
                $.model.edit,
              ),
            ),
      ClickedStarter: ($, { text }) => {
        const saved = savedOf($.queries.saved);
        const now = ($.model.instructions ?? saved.instructions).trimEnd();
        const instructions = `${now}${now === "" ? "" : "\n"}${text}.`;
        const edit = $.model.edit + 1;

        return $.evolve({ instructions, edit, notice: null, failed: false }).run(
          save({ instructions, style: $.model.style ?? saved.style }, edit),
        );
      },
      PickedStyle: ($, { style }) => {
        const edit = $.model.edit + 1;
        const saved = savedOf($.queries.saved);

        return $.evolve({ style, edit, notice: null, failed: false }).run(
          save({ instructions: $.model.instructions ?? saved.instructions, style }, edit),
        );
      },
      Saved: ($, { edit, error }) => {
        if (error !== null) return $.evolve({ notice: error, failed: true });

        return edit === $.model.edit
          ? $.evolve({ instructions: null, style: null, notice: "Saved" })
          : $.model;
      },
    },
    view: (h, model) => {
      const saved = savedOf(h.queries.saved);
      const loaded = AsyncResult.isSuccess(h.queries.saved);
      const instructions = model.instructions ?? saved.instructions;
      const style = model.style ?? saved.style;
      const starters = STARTERS.filter((text) => !instructions.includes(text));

      return h.div.class("st-page").children(
        settingsSection(
          h,
          "About you",
          h.textarea
            .class("st-about")
            .attr("rows", "4")
            .attr("aria-label", "About you")
            .attr("placeholder", "Your role, how you like answers, rules to follow")
            .attr("maxlength", String(PREFERENCES_LIMIT))
            .disabled(!loaded)
            .value(instructions)
            .on("input", ({ value }) => Message.ChangedInstructions({ value }))
            .on("change", () => Message.LeftInstructions()),
          h.div.class("st-chips").children(
            starters.map((text) =>
              h.button
                .key(text)
                .class("st-chip")
                .attr("type", "button")
                .disabled(!loaded)
                .on("click", Message.ClickedStarter({ text }))
                .children(icon(h, "plus", 12, 2), text),
            ),
          ),
        ),
        settingsSection(
          h,
          "How agents answer",
          segments(
            h,
            "How agents answer",
            ResponseStyle.literals.map((value) => [value, STYLE_LABEL[value]] as const),
            style,
            (value) => Message.PickedStyle({ style: value }),
          ),
          h.div
            .class("st-sample")
            .attr("aria-label", `A sample answer: ${STYLE_LABEL[style]}`)
            .attr("role", "group")
            .children(
              h.p.class("st-sample-ask").children(QUESTION),
              h.p.key(style).class("st-sample-answer").children(SAMPLE[style]),
            ),
        ),
        h.p
          .class("st-saved", model.failed && "bad")
          .attr("role", "status")
          .children(
            model.failed ? null : icon(h, "check", 13, 2),
            model.notice ?? "Changes save by themselves.",
          ),
      );
    },
  })
  .pipe(Component.provide([GetPreferences.layer, SavePreferences.layer]));
