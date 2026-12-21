import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { KEY_GROUPS } from "../client/Shortcuts.ts";

const Message = UiSchema.TaggedEnum({ ClickedClose: {} });

const Events = UiSchema.TaggedEnum({ Closed: {} });

/** The list of every key, over the page. */
export const KeysSheet = Html.component({
  name: "KeysSheet",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Message,
  events: Events,
}).make({
  init: () => ({}),
  update: { ClickedClose: ($) => $.emit(Events.Closed()) },
  view: (h) =>
    h.div.class("sheet-layer").children(
      h.button.class("sheet-scrim").attr("aria-label", "Close").on("click", Message.ClickedClose()),
      h.div
        .class("auth-sheet keys-sheet")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-labelledby", "keys-title")
        .children(
          h.span.class("sheet-grip").attr("aria-hidden", "true"),
          h.h2.class("auth-sheet-title").attr("id", "keys-title").children("Keyboard shortcuts"),
          KEY_GROUPS.map((group) =>
            h.section
              .key(group.title)
              .class("keys-group")
              .children(
                h.h3.class("keys-title").children(group.title),
                group.keys.map((item) =>
                  h.div
                    .key(item.does)
                    .class("keys-row")
                    .children(
                      h.span.children(item.does),
                      h.kbd.class("keys-key").children(item.keys),
                    ),
                ),
              ),
          ),
        ),
    ),
});
