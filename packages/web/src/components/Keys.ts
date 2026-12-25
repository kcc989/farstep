import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { KEY_GROUPS } from "../client/Shortcuts.ts";
import { settingsSection } from "../ui/Settings.ts";

/** Settings > Keyboard shortcuts: the list of every key. */
export const KeysPage = Html.component({
  name: "KeysPage",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div
      .class("st-page")
      .children(
        KEY_GROUPS.map((group) =>
          settingsSection(
            h,
            group.title,
            ...group.keys.map((item) =>
              h.div
                .key(item.does)
                .class("keys-row")
                .children(h.span.children(item.does), h.kbd.class("keys-key").children(item.keys)),
            ),
          ),
        ),
      ),
});
