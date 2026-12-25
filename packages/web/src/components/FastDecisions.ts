import { type FastDecisions, FastPart } from "@farstep/contract/SystemOne";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetFastDecisions, SetFastDecision } from "../client/Rpc.ts";
import { settingsRow, settingsSection, toggle } from "../ui/Settings.ts";

/** Settings > Models > Fast decisions: what a small model decides (docs/system-one.md). */

const Message = UiSchema.TaggedEnum({
  Toggled: { part: FastPart, on: Schema.Boolean },
  Saved: { ok: Schema.Boolean },
});

const copy: Record<FastPart, { readonly label: string; readonly sub: string }> = {
  routes: {
    label: "Send clear messages straight to their thread",
    sub: "In a project chat, a small model decides in less than a second where a clear message goes. The project chat answers the rest.",
  },
  results: {
    label: "Read the result when an agent gives no report",
    sub: "A small model reads the agent's last message. When that is not clear, the thread still asks you.",
  },
};

export const FastDecisionsSection = Html.component({
  name: "FastDecisionsSection",
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: Message,
  queries: { fast: { query: GetFastDecisions, args: () => ({}) } },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      Toggled: ($, { part, on }) =>
        $.run(
          SetFastDecision.make({ part, on }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        ),
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const fast = AsyncResult.getOrElse(h.queries.fast, (): FastDecisions | null => null);

      // An older deployment does not know the question.
      if (fast === null) return h.div.class("update-none");

      return h.div
        .class("st-page")
        .children(
          settingsSection(
            h,
            "Fast decisions",
            ...FastPart.literals.map((part) =>
              settingsRow(
                h,
                { key: part, ...copy[part] },
                toggle(h, copy[part].label, fast[part], Message.Toggled({ part, on: !fast[part] })),
              ),
            ),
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
  .pipe(Component.provide([GetFastDecisions.layer, SetFastDecision.layer]));
