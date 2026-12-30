import { Invalid } from "@farstep/contract/Errors";
import {
  DEFAULT_COMMIT,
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
import { Dropdown } from "./Dropdown.ts";

const Message = UiSchema.TaggedEnum({
  ChangedInstructions: { value: Schema.String },
  /** The typing stopped, if no edit came after this one. */
  Paused: { edit: Schema.Number },
  LeftInstructions: {},
  ClickedStarter: { text: Schema.String },
  /** Shows the style's sample; nothing is saved. */
  PickedStyle: { style: ResponseStyle },
  UsedStyle: { style: ResponseStyle },
  PickedTimeZone: { value: Schema.String },
  ChangedCommit: { field: Schema.Literals(["commitName", "commitEmail"]), value: Schema.String },
  LeftCommit: {},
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
};

/** The edits of the last section: only the keys that changed. */
const Details = Schema.Struct({
  timeZone: Schema.optionalKey(Schema.String),
  commitName: Schema.optionalKey(Schema.String),
  commitEmail: Schema.optionalKey(Schema.String),
});

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const ZONES = Intl.supportedValuesOf("timeZone");

const savedOf = (result: AsyncResult.AsyncResult<Preferences, unknown>) =>
  AsyncResult.getOrElse(result, () => DEFAULT_PREFERENCES);

/** What a save sends: the saved values with every edit on top. */
const withEdits = (
  saved: Preferences,
  edits: {
    readonly instructions: string | null;
    readonly style: ResponseStyle | null;
    readonly details: typeof Details.Type;
  },
): Preferences => ({
  ...saved,
  ...edits.details,
  instructions: edits.instructions ?? saved.instructions,
  style: edits.style ?? saved.style,
});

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
    /** The style whose sample is on show; it saves only when the person uses it. */
    preview: Schema.NullOr(ResponseStyle),
    details: Details,
    /** Counts the edits, so that an old save does not drop a newer edit. */
    edit: Schema.Number,
    notice: Schema.NullOr(Schema.String),
    failed: Schema.Boolean,
  }),
  message: Message,
  queries: { saved: { query: GetPreferences, args: () => ({}) } },
})
  .make({
    init: () => ({
      instructions: null,
      style: null,
      preview: null,
      details: {},
      edit: 0,
      notice: null,
      failed: false,
    }),
    update: {
      ChangedInstructions: ($, { value }) => {
        const edit = $.model.edit + 1;

        return $.evolve({ instructions: value, edit, notice: null, failed: false }).run(
          Pause.make({}).pipe(Command.map(() => Message.Paused({ edit }))),
        );
      },
      Paused: ($, { edit }) =>
        edit === $.model.edit && $.model.instructions !== null
          ? $.run(save(withEdits(savedOf($.queries.saved), $.model), edit))
          : $.model,
      LeftInstructions: ($) =>
        $.model.instructions === null
          ? $.model
          : $.run(save(withEdits(savedOf($.queries.saved), $.model), $.model.edit)),
      ClickedStarter: ($, { text }) => {
        const saved = savedOf($.queries.saved);
        const now = ($.model.instructions ?? saved.instructions).trimEnd();
        const instructions = `${now}${now === "" ? "" : "\n"}${text}.`;
        const edit = $.model.edit + 1;

        return $.evolve({ instructions, edit, notice: null, failed: false }).run(
          save({ ...withEdits(saved, $.model), instructions }, edit),
        );
      },
      PickedStyle: ($, { style }) => $.evolve({ preview: style }),
      UsedStyle: ($, { style }) => {
        const edit = $.model.edit + 1;
        const saved = savedOf($.queries.saved);

        return $.evolve({ style, preview: null, edit, notice: null, failed: false }).run(
          save({ ...withEdits(saved, $.model), style }, edit),
        );
      },
      PickedTimeZone: ($, { value }) => {
        const edit = $.model.edit + 1;
        const details = { ...$.model.details, timeZone: value };

        return $.evolve({ details, edit, notice: null, failed: false }).run(
          save(withEdits(savedOf($.queries.saved), { ...$.model, details }), edit),
        );
      },
      ChangedCommit: ($, { field, value }) => {
        const edit = $.model.edit + 1;
        const details = { ...$.model.details, [field]: value };

        return $.evolve({ details, edit, notice: null, failed: false });
      },
      // Half an address is not one, so these save when the person leaves the field.
      LeftCommit: ($) => {
        const { commitName, commitEmail } = $.model.details;

        const details = {
          ...$.model.details,
          ...(commitName === undefined ? undefined : { commitName: commitName.trim() }),
          ...(commitEmail === undefined ? undefined : { commitEmail: commitEmail.trim() }),
        };

        return $.run(
          save(withEdits(savedOf($.queries.saved), { ...$.model, details }), $.model.edit),
        );
      },
      Saved: ($, { edit, error }) => {
        if (error !== null) return $.evolve({ notice: error, failed: true });

        return edit === $.model.edit
          ? $.evolve({ instructions: null, style: null, details: {}, notice: "Saved" })
          : $.model;
      },
    },
    view: (h, model) => {
      if (AsyncResult.isInitial(h.queries.saved)) return h.p.class("st-note").children("Loading");

      const saved = savedOf(h.queries.saved);
      const loaded = AsyncResult.isSuccess(h.queries.saved);
      const instructions = model.instructions ?? saved.instructions;
      const style = model.style ?? saved.style;
      const shown = model.preview ?? style;
      const now = withEdits(saved, model);
      const zone = now.timeZone ?? "";
      const starters = STARTERS.filter((text) => !instructions.includes(text));

      const commitField = (
        field: "commitName" | "commitEmail",
        label: string,
        placeholder: string,
      ) =>
        h.label.class("field").children(
          h.span.class("field-label small").children(label),
          h.input
            .attr("type", field === "commitEmail" ? "email" : "text")
            .attr("autocomplete", "off")
            .attr("aria-label", label)
            .attr("placeholder", placeholder)
            .disabled(!loaded)
            .value(now[field] ?? "")
            .on("input", ({ value }) => Message.ChangedCommit({ field, value }))
            .on("change", () => Message.LeftCommit()),
        );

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
            shown,
            (value) => Message.PickedStyle({ style: value }),
          ),
          h.div
            .class("st-sample")
            .attr("aria-label", `A sample answer: ${STYLE_LABEL[shown]}`)
            .attr("role", "group")
            .children(
              h.p.class("st-sample-ask").children(QUESTION),
              h.p.key(shown).class("st-sample-answer").children(SAMPLE[shown]),
              shown === style
                ? h.p.key("used").class("st-sample-used").children("Agents use this style.")
                : h.button
                    .key("use")
                    .class("button st-sample-use")
                    .attr("type", "button")
                    .disabled(!loaded)
                    .on("click", Message.UsedStyle({ style: shown }))
                    .children(`Use ${STYLE_LABEL[shown]}`),
            ),
        ),
        settingsSection(
          h,
          "Time and commits",
          h.label.class("field").children(
            h.span.class("field-label small").children("Time zone"),
            Dropdown(h, {
              key: "zone",
              props: {
                label: "Time zone",
                options: [
                  { value: "", label: `Same as my device (${deviceZone().replaceAll("_", " ")})` },
                  ...(zone === "" || ZONES.includes(zone) ? ZONES : [zone, ...ZONES]).map(
                    (name) => ({
                      value: name,
                      label: name.replaceAll("_", " "),
                    }),
                  ),
                ],
                value: zone,
                disabled: !loaded,
              },
              onEmit: { Picked: ({ value }) => Message.PickedTimeZone({ value }) },
            }),
          ),
          h.div
            .class("field-pair")
            .children(
              commitField("commitName", "Commit author", DEFAULT_COMMIT.name),
              commitField("commitEmail", "Commit email", DEFAULT_COMMIT.email),
            ),
          h.p
            .class("st-note")
            .children(
              "Agents use your time zone for dates and scheduled tasks, and make commits as this author.",
            ),
        ),
        h.p
          .class("st-saved", model.failed && "bad")
          .attr("role", "status")
          .children(
            model.failed || shown !== style ? null : icon(h, "check", 13, 2),
            model.failed || shown === style
              ? (model.notice ?? "Changes save by themselves.")
              : `This is a preview. Agents still use ${STYLE_LABEL[style]}.`,
          ),
      );
    },
  })
  .pipe(Component.provide([GetPreferences.layer, SavePreferences.layer]));
