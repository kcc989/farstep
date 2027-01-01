import {
  COMMON_EFFORTS,
  Effort,
  EFFORT_LABELS,
  levelOf,
  type Levels,
} from "@farstep/contract/Controls";
import {
  FRONT_MODELS,
  type ModelSettings,
  offerFor,
  offersOf,
  type Credential,
  type ModelChoice,
  type ModelEfforts,
} from "@farstep/contract/Credential";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, Renderer, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { icon } from "../ui/Icons.ts";
import { modelName } from "../ui/View.ts";
import { LayerFocus } from "./LayerFocus.ts";

/** One model the menu offers: value is "credentialId|model". */
export const ModelOption = Schema.Struct({
  value: Schema.String,
  model: Schema.String,
  /** The account, only when two accounts of one provider run the model; else "". */
  account: Schema.String,
});

export type ModelOption = typeof ModelOption.Type;

export const choiceValue = (choice: ModelChoice | null) =>
  choice === null ? "" : `${choice.credentialId}|${choice.model}`;

/** A picker's options and the value of the picked one, "" for none. */
export interface PickerOptions {
  readonly options: ReadonlyArray<ModelOption>;
  readonly current: string;
}

/**
 * The owner's list as a picker's options, and the value of the one that stands for `chosen`.
 * A chosen model that is not in the list comes first, so the picker still shows it.
 */
export const modelOptions = (
  settings: ModelSettings,
  credentials: ReadonlyArray<Credential>,
  chosen: ModelChoice | null,
): PickerOptions => {
  const offers = offersOf(settings, credentials);
  const own = offerFor(offers, chosen);

  const options = offers.map((offer) => ({
    value: choiceValue(offer.choice),
    model: offer.choice.model,
    account: offer.account,
  }));

  if (chosen === null || own !== undefined)
    return { options, current: choiceValue(own?.choice ?? null) };

  const current = choiceValue(chosen);

  return { options: [{ value: current, model: chosen.model, account: "" }, ...options], current };
};

/** The levels of a chosen model, also when its sign-in is not known. */
export const levelsFor = (
  known: ReadonlyArray<ModelEfforts>,
  credentials: ReadonlyArray<Credential>,
  choice: ModelChoice | null,
): Levels | undefined => {
  const provider = credentials.find((item) => item.id === choice?.credentialId)?.provider;
  const same = known.filter((item) => item.model === choice?.model);

  return same.find((item) => item.provider === provider) ?? same[0];
};

/** The same supported choices before and after the first message. */
export const menuEffort = (
  credentials: ReadonlyArray<Credential>,
  choice: ModelChoice | null,
  thinking:
    | { readonly known: ReadonlyArray<ModelEfforts>; readonly wanted: Effort | null }
    | undefined,
) => {
  if (thinking === undefined || choice === null) return null;
  const levels = levelsFor(thinking.known, credentials, choice);
  const current = levelOf(levels, thinking.wanted);

  return current === null ? null : { current, levels: levels?.efforts ?? COMMON_EFFORTS };
};

/** An option's name, for a menu that has no room for a second line of text. */
export const optionName = (option: ModelOption) =>
  option.account === ""
    ? modelName(option.model)
    : `${modelName(option.model)} (${option.account})`;

/** The button's box, and the box that a menu on it must stay in, in window pixels. */
const Space = Schema.Struct({
  top: Schema.Number,
  bottom: Schema.Number,
  left: Schema.Number,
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
  PickedEffort: { effort: Effort },
  PressedKey: { key: Schema.String },
  Focused: {},
});

const Events = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
  PickedEffort: { effort: Effort },
});

const Trigger = Html.ref("ModelMenuTrigger", "button");

const More = Html.ref("ModelMenuMore", "div");

const EffortRow = Html.ref("ModelMenuEffort", "div");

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
      const { top, bottom, left, right } = trigger.getBoundingClientRect();

      const space = {
        top,
        bottom,
        left,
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
 * The menu ends level with the button's right edge, or starts level with its left
 * one (`fromLeft`), moved by `shift` to stay in view. The side menu goes left, else
 * right, else opens inside the menu.
 */
const Place = Schema.Struct({
  side: Schema.Literals(["above", "below"]),
  room: Schema.Number,
  sideRoom: Schema.Number,
  shift: Schema.Number,
  more: Schema.Literals(["left", "right", "inside"]),
});

const placeOf = (space: typeof Space.Type, fromLeft: boolean): typeof Place.Type => {
  const above = space.top - space.minY;
  const below = space.maxY - space.bottom;
  const end = fromLeft ? space.left + WIDTH : space.right;
  const left = Math.max(space.minX + GAP, Math.min(end, space.maxX - GAP) - WIDTH);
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

/**
 * A composer's model picker: the model's name on the button, and a menu like
 * Claude's (names only, a check on the current one, number keys, "More models"
 * for the end of a long list, a muted note at the foot).
 */
export const ModelMenu = Html.component({
  name: "ModelMenu",
  props: Schema.Struct({
    options: Schema.Array(ModelOption),
    /** The picked value; "" for none. */
    current: Schema.String,
    note: Schema.String,
    ariaLabel: Schema.String,
    /**
     * The level that runs and those that the model has, picked in the same menu and shown after
     * the model; null where there is none.
     */
    effort: Schema.NullOr(Schema.Struct({ current: Effort, levels: Schema.Array(Effort) })),
    /** The words of a plain button in place of the picker, for a menu that does more than pick. */
    button: Schema.optional(Schema.String),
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
      $.evolve({ open: true, side: null, place: placeOf(space, $.props.button !== undefined) }),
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
      const rows = $.props.options.slice(0, FRONT_MODELS);
      const picked = /^[1-9]$/.test(key) ? rows[Number(key) - 1]?.value : undefined;

      return picked === undefined
        ? $.model
        : $.evolve({ open: false, side: null }).emit(Events.Picked({ value: picked }));
    },
    Focused: ($) => $.model,
  },
  view: (h, model) => {
    const props = h.props;
    const currentOption = props.options.find((option) => option.value === props.current);

    const front = props.options.slice(0, FRONT_MODELS);
    const more = props.options.slice(FRONT_MODELS);

    const shown =
      props.button ??
      (currentOption === undefined ? "Choose a model" : modelName(currentOption.model));

    let shortcut = 0;

    const row = (value: string, label: string, sub: string) => {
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
            .children(label, sub === "" ? null : h.span.class("model-menu-sub").children(sub)),
          selected
            ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2))
            : shortcut <= 9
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
          h.span.class("model-menu-name").children(optionName(option)),
          selected ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2)) : null,
        );
    };

    const effortRow = ({ current, levels }: { current: Effort; levels: ReadonlyArray<Effort> }) =>
      h.div
        .ref(EffortRow)
        .class("model-menu-more", model.side === "effort" && "open")
        .children(
          h.button
            .class("model-menu-row")
            .attr("type", "button")
            .attr("role", "menuitem")
            .attr("aria-haspopup", "menu")
            .attr("aria-expanded", model.side === "effort" ? "true" : "false")
            .on("click", Message.ToggledSide({ side: "effort" }))
            .children(
              h.span.class("model-menu-name").children("Effort"),
              h.span
                .class("model-menu-chevron")
                .children(
                  h.span.class("model-menu-value").children(EFFORT_LABELS[current]),
                  icon(h, "chevronRight", 14, 2),
                ),
            ),
          h.div
            .class("model-submenu effort-submenu")
            .attr("role", "menu")
            .attr("aria-label", "Effort")
            .children(
              levels.map((effort) =>
                h.button
                  .key(effort)
                  .class("model-menu-row", effort === current && "selected")
                  .attr("type", "button")
                  .attr("role", "menuitemradio")
                  .attr("aria-checked", effort === current ? "true" : "false")
                  .on("click", Message.PickedEffort({ effort }))
                  .children(
                    h.span.class("model-menu-name").children(EFFORT_LABELS[effort]),
                    effort === current
                      ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2))
                      : null,
                  ),
              ),
            ),
        );

    return h.div.class("model-menu").children(
      h.button
        .ref(Trigger)
        .class(props.button === undefined ? "model-picker" : "button button-small")
        .attr("type", "button")
        .attr("aria-label", props.ariaLabel)
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", model.open ? "true" : "false")
        .attr("title", shown)
        .on("click", Message.Toggled())
        .children(
          props.button ?? h.span.class("model-picker-model").children(shown),
          props.effort === null
            ? null
            : h.span.class("model-picker-effort").children(EFFORT_LABELS[props.effort.current]),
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
            .onMount(LayerFocus())
            .attr("role", "menu")
            .attr("aria-label", props.ariaLabel)
            .on("keydown", ({ key }) =>
              /^[1-9]$/.test(key) ? Message.PressedKey({ key }) : undefined,
            )
            .children(
              h.div
                .class("model-menu-list")
                .children(
                  front.map((option) => row(option.value, modelName(option.model), option.account)),
                ),
              more.length === 0 && props.effort === null
                ? null
                : h.div.class("model-menu-divider").attr("role", "separator"),
              props.effort === null ? null : effortRow(props.effort),
              more.length === 0
                ? null
                : h.div
                    .ref(More)
                    .class("model-menu-more", model.side === "more" && "open")
                    .children(
                      h.button
                        .class("model-menu-row")
                        .attr("type", "button")
                        .attr("role", "menuitem")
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
                        .children(more.map(subRow)),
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
