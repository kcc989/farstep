import { Effort, EFFORT_LABELS } from "@farstep/contract/Controls";
import { ModelEntry, Provider } from "@farstep/contract/Credential";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, Renderer, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { icon } from "../ui/Icons.ts";
import { modelName, providerName, providerShort } from "../ui/View.ts";

/** One model the menu offers: value is "credentialId|model". */
export const ModelOption = Schema.Struct({
  value: Schema.String,
  model: Schema.String,
  provider: Provider,
  /** The credential's own label, when the owner has two of one provider. */
  label: Schema.String,
});

export type ModelOption = typeof ModelOption.Type;

/** The button's box, and the box that a menu on it must stay in, in window pixels. */
const Space = Schema.Struct({
  top: Schema.Number,
  bottom: Schema.Number,
  right: Schema.Number,
  minX: Schema.Number,
  maxX: Schema.Number,
  minY: Schema.Number,
  maxY: Schema.Number,
});

/** The lists that open beside the menu. */
const Side = Schema.Literals(["effort", "more"]);

const Message = UiSchema.TaggedEnum({
  Toggled: {},
  Measured: { space: Space },
  Closed: {},
  ToggledSide: { side: Side },
  Picked: { value: Schema.String },
  PickedEffort: { effort: Schema.NullOr(Effort) },
  PressedKey: { key: Schema.String },
  Focused: {},
});

const Events = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
  /** Null is the default of the project or the model. */
  PickedEffort: { effort: Schema.NullOr(Effort) },
});

const Panel = Html.ref("ModelMenuPanel", "div");

const Trigger = Html.ref("ModelMenuTrigger", "button");

const More = Html.ref("ModelMenuMore", "div");

const EffortRow = Html.ref("ModelMenuEffort", "div");

const EFFORTS = [null, ...Effort.literals];

const effortLabel = (effort: Effort | null) =>
  effort === null ? "Default" : EFFORT_LABELS[effort];

/** Space between the button, the menu and the edge it must stay in. */
const GAP = 8;

/** The menu's and the side menu's width, and the space between them, as in styles.css. */
const WIDTH = 264;

const SIDE_GAP = 6;

/**
 * Measures the button and the part of the window its menu can show in: the
 * window, less what each ancestor that clips its content (a pane, a sheet)
 * cuts off. A fixed ancestor, such as a dialog, is not clipped by those above it.
 */
const MeasureSpace = Command.make("farstep/MeasureMenuSpace", {}, () =>
  Effect.map(
    Renderer.Refs.use((refs) => refs.lookup(Trigger)),
    Option.map((trigger) => {
      const { top, bottom, right } = trigger.getBoundingClientRect();

      const space = {
        top,
        bottom,
        right,
        minX: 0,
        maxX: globalThis.innerWidth,
        minY: 0,
        maxY: globalThis.innerHeight,
      };

      for (let node = trigger.parentElement; node !== null; node = node.parentElement) {
        const style = globalThis.getComputedStyle(node);

        if (style.overflowX !== "visible" || style.overflowY !== "visible") {
          const box = node.getBoundingClientRect();

          space.minX = Math.max(space.minX, box.left);
          space.maxX = Math.min(space.maxX, box.right);
          space.minY = Math.max(space.minY, box.top);
          space.maxY = Math.min(space.maxY, box.bottom);
        }

        if (style.position === "fixed") break;
      }

      return space;
    }),
  ),
);

/**
 * Where the menu opens: on the side of the button with more room, and never
 * taller than that room. The side menu ends level with the menu's foot, so it
 * can also use the height beside the button when the menu opens below.
 *
 * The menu ends level with the button's right edge, moved by `shift` to stay in
 * view. The side menu goes left, else right, else opens inside the menu.
 */
const Place = Schema.Struct({
  side: Schema.Literals(["above", "below"]),
  room: Schema.Number,
  sideRoom: Schema.Number,
  shift: Schema.Number,
  more: Schema.Literals(["left", "right", "inside"]),
});

const placeOf = (space: typeof Space.Type): typeof Place.Type => {
  const above = space.top - space.minY;
  const below = space.maxY - space.bottom;
  const left = Math.max(space.minX + GAP, Math.min(space.right, space.maxX - GAP) - WIDTH);
  const right = left + WIDTH;
  const beside = SIDE_GAP + WIDTH + GAP;

  return {
    ...(below > above
      ? { side: "below", room: below - 2 * GAP, sideRoom: space.bottom - space.minY }
      : { side: "above", room: above - 2 * GAP, sideRoom: above - 2 * GAP }),
    shift: right - space.right,
    more: left - beside >= space.minX ? "left" : right + beside <= space.maxX ? "right" : "inside",
  };
};

/** Whose model a favorite is: the credential's label when it has its own, or the provider. */
const sourceOf = (option: ModelOption) =>
  option.label !== "" && option.label !== providerName[option.provider]
    ? option.label
    : providerShort[option.provider];

/** Most rows that get a number key. */
const SHORTCUTS = 9;

const credentialOf = (value: string) => value.split("|")[0] ?? "";

/**
 * The menu's lists: the owner's favorites in their order, then the other models
 * of the current model's provider; "More models" holds the rest, grouped by
 * provider. A model shows once.
 */
const listsOf = (
  all: ReadonlyArray<ModelOption>,
  current: string | null,
  favorites: ReadonlyArray<ModelEntry>,
) => {
  const starred = favorites.flatMap((entry) =>
    all.filter((option) => option.provider === entry.provider && option.model === entry.model),
  );

  const options = all.filter((option) => !starred.includes(option));

  const head = all.find((option) => option.value === current) ?? all[0];

  const mainCredential = head === undefined ? "" : credentialOf(head.value);

  const main = options.filter((option) => credentialOf(option.value) === mainCredential);

  const rest = options.filter((option) => credentialOf(option.value) !== mainCredential);

  const groups: Array<{ key: string; title: string; options: Array<ModelOption> }> = [];

  for (const option of rest) {
    const key = credentialOf(option.value);
    const group = groups.find((item) => item.key === key);

    if (group === undefined) groups.push({ key, title: groupTitle(option), options: [option] });
    else group.options.push(option);
  }

  return { starred, main, groups };
};

const groupTitle = (option: ModelOption) =>
  option.label !== "" && option.label !== providerName[option.provider]
    ? `${providerName[option.provider]} · ${option.label}`
    : providerName[option.provider];

/**
 * A composer's model picker: the model's name on the button, and a menu like
 * Claude's (names only, a check on the current one, number keys, "More models"
 * for other providers, a muted note at the foot).
 */
export const ModelMenu = Html.component({
  name: "ModelMenu",
  props: Schema.Struct({
    options: Schema.Array(ModelOption),
    favorites: Schema.Array(ModelEntry),
    /** The picked value; "" is the default row. */
    current: Schema.String,
    /** The default row's label, such as "Project default (Opus 5.5)"; null for none. */
    defaultLabel: Schema.NullOr(Schema.String),
    /** What the button shows when the default row is picked. */
    defaultModel: Schema.NullOr(Schema.String),
    note: Schema.String,
    ariaLabel: Schema.String,
    /** The effort, picked in the same menu and shown after the model; null where there is none. */
    effort: Schema.NullOr(Schema.Struct({ current: Schema.NullOr(Effort) })),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    side: Schema.NullOr(Side),
    place: Schema.NullOr(Place),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ open: false, side: null, place: null }),
  update: {
    Toggled: ($) =>
      $.model.open
        ? $.evolve({ open: false, side: null })
        : $.run(
            MeasureSpace.make({}).pipe(
              Command.map(
                Option.match({
                  onNone: () => Message.Closed(),
                  onSome: (space) => Message.Measured({ space }),
                }),
              ),
            ),
          ),
    Measured: ($, { space }) =>
      $.evolve({ open: true, side: null, place: placeOf(space) }).run(
        HtmlCommand.focus(Panel, () => Message.Focused(), { preventScroll: true }),
      ),
    Closed: ($) => $.evolve({ open: false, side: null }),
    // Inside the menu the list can open below the fold, so bring it into view.
    ToggledSide: ($, { side }) =>
      $.model.side === side
        ? $.evolve({ side: null })
        : $.evolve({ side }).run(
            HtmlCommand.scrollIntoView(
              side === "more" ? More : EffortRow,
              () => Message.Focused(),
              { block: "nearest" },
            ),
          ),
    Picked: ($, { value }) => $.evolve({ open: false, side: null }).emit(Events.Picked({ value })),
    PickedEffort: ($, { effort }) =>
      $.evolve({ open: false, side: null }).emit(Events.PickedEffort({ effort })),
    PressedKey: ($, { key }) => {
      if (key === "Escape") return $.evolve({ open: false, side: null });

      const { starred, main } = listsOf(
        $.props.options,
        $.props.current === "" ? null : $.props.current,
        $.props.favorites,
      );

      const rows = [
        ...($.props.defaultLabel === null ? [] : [""]),
        ...[...starred, ...main].map((o) => o.value),
      ];

      const picked = /^[1-9]$/.test(key) ? rows[Number(key) - 1] : undefined;

      return picked === undefined
        ? $.model
        : $.evolve({ open: false, side: null }).emit(Events.Picked({ value: picked }));
    },
    Focused: ($) => $.model,
  },
  view: (h, model) => {
    const props = h.props;
    const currentOption = props.options.find((option) => option.value === props.current);

    const { starred, main, groups } = listsOf(
      props.options,
      currentOption?.value ?? null,
      props.favorites,
    );

    const shown =
      currentOption === undefined
        ? props.defaultModel === null
          ? "Choose a model"
          : modelName(props.defaultModel)
        : modelName(currentOption.model);

    // The provider shows on the button only when the same name is on two providers.
    const clash =
      currentOption !== undefined &&
      props.options.some(
        (option) =>
          option.provider !== currentOption.provider &&
          modelName(option.model) === modelName(currentOption.model),
      );

    let shortcut = 0;

    const row = (value: string, label: string, sub: string | null) => {
      const selected = value === props.current;

      shortcut += 1;

      return h.button
        .key(`row-${value}`)
        .class("model-menu-row", selected && "selected")
        .attr("type", "button")
        .attr("role", "menuitemradio")
        .attr("aria-checked", selected ? "true" : "false")
        .on("click", Message.Picked({ value }))
        .children(
          h.span
            .class("model-menu-name")
            .children(label, sub === null ? null : h.span.class("model-menu-sub").children(sub)),
          selected
            ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2))
            : shortcut <= SHORTCUTS
              ? h.kbd.class("model-menu-key").children(String(shortcut))
              : null,
        );
    };

    const subRow = (option: ModelOption) => {
      const selected = option.value === props.current;

      return h.button
        .key(`sub-${option.value}`)
        .class("model-menu-row", selected && "selected")
        .attr("type", "button")
        .attr("role", "menuitemradio")
        .attr("aria-checked", selected ? "true" : "false")
        .on("click", Message.Picked({ value: option.value }))
        .children(
          h.span.class("model-menu-name").children(modelName(option.model)),
          selected ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2)) : null,
        );
    };

    const effortRow = (current: Effort | null) =>
      h.div
        .ref(EffortRow)
        .class("model-menu-more", model.side === "effort" && "open")
        .children(
          h.button
            .class("model-menu-row")
            .attr("type", "button")
            .attr("aria-haspopup", "menu")
            .attr("aria-expanded", model.side === "effort" ? "true" : "false")
            .on("click", Message.ToggledSide({ side: "effort" }))
            .children(
              h.span.class("model-menu-name").children("Effort"),
              h.span
                .class("model-menu-chevron")
                .children(
                  h.span.class("model-menu-value").children(effortLabel(current)),
                  icon(h, "chevronRight", 14, 2),
                ),
            ),
          h.div
            .class("model-submenu effort-submenu")
            .attr("role", "menu")
            .attr("aria-label", "Effort")
            .children(
              EFFORTS.map((effort) =>
                h.button
                  .key(effort ?? "default")
                  .class("model-menu-row", effort === current && "selected")
                  .attr("type", "button")
                  .attr("role", "menuitemradio")
                  .attr("aria-checked", effort === current ? "true" : "false")
                  .on("click", Message.PickedEffort({ effort }))
                  .children(
                    h.span.class("model-menu-name").children(effortLabel(effort)),
                    effort === current
                      ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2))
                      : null,
                  ),
              ),
            ),
        );

    const mainTitle = main[0] === undefined ? null : groupTitle(main[0]);

    return h.div.class("model-menu").children(
      h.button
        .ref(Trigger)
        .class("model-picker")
        .attr("type", "button")
        .attr("aria-label", props.ariaLabel)
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", model.open ? "true" : "false")
        .attr(
          "title",
          currentOption === undefined
            ? (props.defaultLabel ?? shown)
            : `${modelName(currentOption.model)} · ${providerName[currentOption.provider]}`,
        )
        .on("click", Message.Toggled())
        .children(
          h.span.class("model-picker-model").children(shown),
          // With an effort after it the provider would be a third word: the title and the menu say it.
          clash && currentOption !== undefined && props.effort === null
            ? h.span.class("model-picker-provider").children(providerShort[currentOption.provider])
            : null,
          props.effort === null || props.effort.current === null
            ? null
            : h.span.class("model-picker-effort").children(effortLabel(props.effort.current)),
          icon(h, "chevronDown", 12, 2.2),
        ),
      model.open
        ? h.button
            .class("model-menu-scrim")
            .attr("type", "button")
            .attr("tabindex", "-1")
            .attr("aria-label", "Close")
            .on("click", Message.Closed())
        : null,
      model.open
        ? h.div
            .ref(Panel)
            .class(
              "model-menu-panel",
              model.place?.side === "below" && "below",
              model.place !== null && `more-${model.place.more}`,
            )
            .attr(
              "style",
              model.place === null
                ? ""
                : `--menu-room: ${model.place.room}px; --submenu-room: ${model.place.sideRoom}px; --menu-shift: ${model.place.shift}px`,
            )
            .attr("role", "menu")
            .attr("aria-label", props.ariaLabel)
            .attr("tabindex", "-1")
            .on("keydown", ({ key }) =>
              key === "Escape" || /^[1-9]$/.test(key) ? Message.PressedKey({ key }) : undefined,
            )
            .children(
              starred.length > 0 || groups.length === 0 || mainTitle === null
                ? null
                : h.div.class("model-menu-title").children(mainTitle),
              h.div
                .class("model-menu-list")
                .children(
                  props.defaultLabel === null ? null : row("", props.defaultLabel, null),
                  starred.length === 0
                    ? null
                    : h.div.class("model-menu-title").children("Favorites"),
                  ...starred.map((option) =>
                    row(option.value, modelName(option.model), sourceOf(option)),
                  ),
                  starred.length === 0 || mainTitle === null
                    ? null
                    : h.div.class("model-menu-title").children(mainTitle),
                  ...main.map((option) => row(option.value, modelName(option.model), null)),
                ),
              groups.length === 0 && props.effort === null
                ? null
                : h.div.class("model-menu-divider").attr("role", "separator"),
              props.effort === null ? null : effortRow(props.effort.current),
              groups.length === 0
                ? null
                : h.div
                    .ref(More)
                    .class("model-menu-more", model.side === "more" && "open")
                    .children(
                      h.button
                        .class("model-menu-row")
                        .attr("type", "button")
                        .attr("aria-haspopup", "menu")
                        .attr("aria-expanded", model.side === "more" ? "true" : "false")
                        .on("click", Message.ToggledSide({ side: "more" }))
                        .children(
                          h.span.class("model-menu-name").children("More models"),
                          h.span
                            .class("model-menu-chevron")
                            .children(icon(h, "chevronRight", 14, 2)),
                        ),
                      h.div
                        .class("model-submenu")
                        .attr("role", "menu")
                        .attr("aria-label", "More models")
                        .children(
                          groups.map((group, index) =>
                            h.div
                              .key(group.key)
                              .class("model-menu-group")
                              .children(
                                index === 0 ? null : h.div.class("model-menu-divider"),
                                h.div.class("model-menu-title").children(group.title),
                                ...group.options.map(subRow),
                              ),
                          ),
                        ),
                    ),
              props.note === ""
                ? null
                : h.div.class("model-menu-divider").attr("role", "separator"),
              props.note === "" ? null : h.p.class("model-menu-note").children(props.note),
            )
        : null,
    );
  },
});
