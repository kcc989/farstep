import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Select, SelectItem } from "effect/ui/kit";
import { icon } from "../ui/Icons.ts";

const Message = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  Picked: { value: Schema.String },
});

const Events = UiSchema.TaggedEnum({ Picked: { value: Schema.String } });

/**
 * One choice from a list, in place of the browser's own select: a field that opens a menu with
 * the look of the model menu. The kit's `Select` has the keys, the focus and the ARIA roles.
 */
export const Dropdown = Html.component({
  name: "Dropdown",
  props: Schema.Struct({
    /** The name for screen readers. */
    label: Schema.String,
    options: Schema.Array(SelectItem),
    /** The picked value. With one that is not in the options, the field asks to choose. */
    value: Schema.String,
    disabled: Schema.optional(Schema.Boolean),
    /** The class of a narrow one, at the right of a row; else it fills its field. */
    look: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open }),
    Picked: ($, { value }) =>
      value === $.props.value ? $.model : $.emit(Events.Picked({ value })),
  },
  view: (h, model) => {
    const { label, options, value, disabled, look } = h.props;

    return Select(h, {
      props: {
        open: model.open,
        items: options,
        value: options.some((option) => option.value === value) ? value : null,
        // The kit reads "" as nothing picked, and then shows the placeholder.
        placeholder: options.find((option) => option.value === value)?.label ?? "Choose",
        disabled: disabled ?? false,
        alignItemWithTrigger: false,
        // A narrow one stands at the right of its row, and its menu can be wider than it.
        align: look === undefined ? "start" : "end",
        sideOffset: 6,
        collisionPadding: 8,
      },
      onEmit: {
        RequestedOpen: () => Message.Toggled({ open: true }),
        RequestedClose: () => Message.Toggled({ open: false }),
        Picked: ({ value: picked }) =>
          Predicate.isString(picked) ? Message.Picked({ value: picked }) : undefined,
        Settled: () => undefined,
      },
      view: (select) =>
        h.div.class("dropdown", look).children(
          select
            .trigger(h.button)
            .class("dropdown-button")
            .attr("aria-label", label)
            .children(select.value(h.span).class("dropdown-value"), icon(h, "chevronDown", 14, 2)),
          select.backdrop(h.div).class("dropdown-scrim"),
          select
            .positioner(h.div)
            .class("dropdown-layer")
            // In a <label>, a click on an option also clicks the button, which opens the menu again.
            .on("click", () => undefined, { preventDefault: "always" })
            .children(
              select
                .popup(h.div)
                .class("dropdown-panel")
                .attr("aria-label", label)
                .children(
                  select.mounted
                    ? options.map((option) =>
                        select
                          .item({ element: h.div, value: option.value })
                          .class("model-menu-row dropdown-row")
                          .children(
                            select.itemText(h.div).class("model-menu-name").children(option.label),
                            select
                              .itemIndicator({ element: h.span, value: option.value })
                              ?.class("model-menu-check")
                              .children(icon(h, "check", 16, 2)),
                          ),
                      )
                    : null,
                ),
            ),
        ),
    });
  },
});
