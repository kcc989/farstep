import { type Trial, TrialMode, TrialPart, TrialRight } from "@farstep/contract/SystemOne";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { JudgeTrial, ListTrials, SetTrial } from "../client/Rpc.ts";
import { segments, settingsRow, settingsSection } from "../ui/Settings.ts";

/**
 * Settings > Models > Fast decisions: what a small model may decide in place of an agent, the trial
 * on the person's own work, and the cases where the two disagree (docs/system-one.md).
 */

const Message = UiSchema.TaggedEnum({
  PickedMode: { part: TrialPart, mode: TrialMode },
  Judged: { key: Schema.String, right: TrialRight },
  Saved: { ok: Schema.Boolean },
});

const copy: Record<
  TrialPart,
  { readonly label: string; readonly off: string; readonly on: string }
> = {
  routes: {
    label: "Send clear messages straight to their thread",
    off: "In a project chat, a small model decides in less than a second where a clear message goes. The trial compares it with your agent first and changes nothing.",
    on: "The project chat answers only what is not clear.",
  },
  results: {
    label: "Read the result when an agent gives no report",
    off: "A small model reads the agent's last message, so the thread does not stop to ask you. The trial compares it with real reports first and changes nothing.",
    on: "When the last message is not clear, the thread still asks you.",
  },
};

const modeLabel: Record<TrialMode, string> = { off: "Off", trial: "Trial", on: "On" };

const subOf = ({ mode, part, says }: Trial) => (mode === "trial" ? says : copy[part][mode]);

/** The first case that waits. Its two answers are the buttons, so one press settles it. */
const caseOf = (h: Html.H<typeof Message.Type>, { open, part }: Trial) => {
  const [first] = open;

  if (first === undefined) return null;

  const answer = (right: TrialRight, text: string) =>
    h.button
      .key(right)
      .class("button")
      .attr("type", "button")
      .on("click", Message.Judged({ key: first.key, right }))
      .children(text);

  return h.div
    .key(first.key)
    .class("trial-case")
    .attr("role", "group")
    .attr("aria-label", "Which was right?")
    .children(
      h.span
        .class("st-sub")
        .children(
          `${part === "routes" ? "You wrote" : "The agent wrote"}${open.length === 1 ? "" : ` (1 of ${open.length})`}`,
        ),
      h.p.class("trial-text").children(first.text),
      h.span.class("st-sub").children("Which was right?"),
      h.div
        .class("trial-answers")
        .children(
          answer("now", first.now),
          answer("small", first.small),
          answer("neither", "Neither"),
        ),
    );
};

export const TrialsSection = Html.component({
  name: "TrialsSection",
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: Message,
  queries: { trials: { query: ListTrials, args: () => ({}) } },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      PickedMode: ($, { part, mode }) =>
        $.run(
          SetTrial.make({ part, mode }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        ),
      Judged: ($, { key, right }) =>
        $.run(
          JudgeTrial.make({ key, right }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        ),
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const trials = AsyncResult.getOrElse(h.queries.trials, (): ReadonlyArray<Trial> => []);

      // An older deployment does not know the question.
      if (trials.length === 0) return h.div.class("update-none");

      return h.div.class("st-page").children(
        settingsSection(
          h,
          "Fast decisions",
          ...trials.flatMap((trial) => [
            settingsRow(
              h,
              { key: trial.part, label: copy[trial.part].label, sub: subOf(trial) },
              segments(
                h,
                copy[trial.part].label,
                TrialMode.literals.flatMap((mode) =>
                  mode === "on" && !trial.passed && trial.mode !== "on"
                    ? []
                    : [[mode, modeLabel[mode]] as const],
                ),
                trial.mode,
                (mode) => Message.PickedMode({ part: trial.part, mode }),
              ),
            ),
            trial.mode === "trial" ? caseOf(h, trial) : null,
          ]),
          model.failed
            ? h.p
                .key("failed")
                .class("st-note bad")
                .attr("role", "alert")
                .children("Not saved. Try again.")
            : null,
        ),
      );
    },
  })
  .pipe(Component.provide([ListTrials.layer, SetTrial.layer, JudgeTrial.layer]));
