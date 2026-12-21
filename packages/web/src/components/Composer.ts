import {
  type ControlsPatch,
  Effort,
  EFFORT_LABELS,
  PermissionMode,
  resolveControls,
} from "@farstep/contract/Controls";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { ContextUsage, ThreadSpend } from "@farstep/contract/Thread";
import type { PlanUsage } from "@farstep/contract/Usage";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  GetControls,
  GetProject,
  ListCustomizations,
  ListPlanUsage,
  SetControls,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { money, tokenCount } from "../ui/View.ts";
import { ControlsEditor, modeHint, modeLabel, skillNames } from "./Controls.ts";

/**
 * What goes with a message box: the plus menu in it, and below it, as small plain text,
 * the effort, the permission mode and a ring for how full the context is.
 */

/** A chat that opens is ready to type in. On a touch screen that would open the keyboard. */
export const FocusOnOpen = Mount.make("FocusOnOpen", {}, (input: HTMLTextAreaElement) =>
  Effect.sync(() => {
    if (globalThis.matchMedia("(hover: hover)").matches) toEnd(input);

    return Component.noop;
  }),
);

const toEnd = (input: HTMLTextAreaElement) => {
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
};

/** A key for the page itself: an open menu or dialog, a field, or a button that Space presses. */
const isTaken = (event: KeyboardEvent) => {
  const at = globalThis.document.activeElement;

  if (at?.closest("input, textarea, select, iframe, [contenteditable], [role=menu]")) return true;

  if (globalThis.document.querySelector("[aria-modal=true]") !== null) return true;

  return event.key === " " && at !== null && at !== globalThis.document.body;
};

/** The message box of a chat: ready on open, and what is typed elsewhere on the page goes in it. */
export const ComposerFocus = Mount.make("ComposerFocus", {}, (input: HTMLTextAreaElement) =>
  Effect.gen(function* () {
    if (globalThis.matchMedia("(hover: hover)").matches) toEnd(input);

    const typed = (event: KeyboardEvent) => {
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing;

      // The key goes on to the box that has the focus now.
      if (event.key.length === 1 && plain && !event.defaultPrevented && !isTaken(event))
        toEnd(input);
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => globalThis.document.addEventListener("keydown", typed)),
      () => Effect.sync(() => globalThis.document.removeEventListener("keydown", typed)),
    );

    return yield* Effect.never;
  }),
);

/* ---------- A small menu of choices ---------- */

const Choice = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  hint: Schema.String,
});

const ChoiceMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Closed: {},
  Focused: {},
  Picked: { value: Schema.String },
});

const ChoiceEvents = UiSchema.TaggedEnum({ Picked: { value: Schema.String } });

const ChoicePanel = Html.ref("ChoicePanel", "div");

/** A word below the message box that opens a short list. Number keys pick, Escape closes. */
const ChoiceMenu = Html.component({
  name: "ChoiceMenu",
  props: Schema.Struct({
    /** Names the button for shortcuts and tests. */
    id: Schema.String,
    choices: Schema.Array(Choice),
    current: Schema.String,
    shown: Schema.String,
    ariaLabel: Schema.String,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ChoiceMessage,
  events: ChoiceEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($) =>
      $.model.open
        ? $.evolve({ open: false })
        : $.evolve({ open: true }).run(
            HtmlCommand.focus(ChoicePanel, () => ChoiceMessage.Focused(), { preventScroll: true }),
          ),
    Closed: ($) => $.evolve({ open: false }),
    Focused: ($) => $.model,
    Picked: ($, { value }) => $.evolve({ open: false }).emit(ChoiceEvents.Picked({ value })),
  },
  view: (h, model) =>
    h.div.class("model-menu").children(
      h.button
        .class("foot-button", `foot-${h.props.id}`)
        .attr("type", "button")
        .attr("aria-label", `${h.props.ariaLabel}: ${h.props.shown}`)
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", model.open ? "true" : "false")
        .on("click", ChoiceMessage.Toggled())
        .children(h.props.shown),
      model.open
        ? h.button
            .class("model-menu-scrim")
            .attr("type", "button")
            .attr("tabindex", "-1")
            .attr("aria-label", "Close")
            .on("click", ChoiceMessage.Closed())
        : null,
      model.open
        ? h.div
            .ref(ChoicePanel)
            .class("model-menu-panel choice-panel")
            .attr("role", "menu")
            .attr("aria-label", h.props.ariaLabel)
            .attr("tabindex", "-1")
            .on("keydown", ({ key }) => {
              if (key === "Escape") return ChoiceMessage.Closed();

              const picked = /^[1-9]$/.test(key) ? h.props.choices[Number(key) - 1] : undefined;

              return picked === undefined
                ? undefined
                : ChoiceMessage.Picked({ value: picked.value });
            })
            .children(
              h.props.choices.map((choice, index) => {
                const selected = choice.value === h.props.current;

                return h.button
                  .key(choice.value)
                  .class("model-menu-row choice-row", choice.hint !== "" && "choice-hinted")
                  .attr("type", "button")
                  .attr("role", "menuitemradio")
                  .attr("aria-checked", selected ? "true" : "false")
                  .on("click", ChoiceMessage.Picked({ value: choice.value }))
                  .children(
                    h.span
                      .class("choice-text")
                      .children(
                        h.span.children(choice.label),
                        choice.hint === ""
                          ? null
                          : h.span.class("choice-hint").children(choice.hint),
                      ),
                    selected
                      ? h.span.class("model-menu-check").children(icon(h, "check", 16, 2))
                      : h.kbd.class("model-menu-key").children(String(index + 1)),
                  );
              }),
            )
        : null,
    ),
});

/* ---------- Effort and permission mode ---------- */

const ModesMessage = UiSchema.TaggedEnum({
  PickedMode: { value: Schema.String },
  PickedEffort: { value: Schema.String },
  Saved: { ok: Schema.Boolean },
});

const ModesEvents = UiSchema.TaggedEnum({ Failed: { reason: Schema.String } });

const MODE_CHOICES = PermissionMode.literals.map((mode) => ({
  value: mode,
  label: modeLabel[mode],
  hint: modeHint[mode],
}));

const EFFORT_CHOICES = [
  { value: "", label: "Default", hint: "" },
  ...Effort.literals.map((effort) => ({ value: effort, label: EFFORT_LABELS[effort], hint: "" })),
];

const saveControls = (
  chat: { readonly projectId: string; readonly threadId: string },
  patch: ControlsPatch,
) =>
  SetControls.make({
    scope: "chat",
    projectId: ProjectId.make(chat.projectId),
    threadId: ThreadId.make(chat.threadId),
    patch,
  }).pipe(
    Command.match({
      onSuccess: () => ModesMessage.Saved({ ok: true }),
      onFailure: () => ModesMessage.Saved({ ok: false }),
    }),
  );

/** This chat's effort and permission mode, each a word that opens its choices. */
export const ChatModes = Html.component({
  name: "ChatModes",
  props: Schema.Struct({ projectId: Schema.String, threadId: Schema.String }),
  model: Schema.Struct({}),
  message: ModesMessage,
  events: ModesEvents,
  queries: {
    view: {
      query: GetControls,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {
      PickedMode: ($, { value }) =>
        $.run(
          saveControls($.props, {
            mode: Option.getOrNull(Schema.decodeUnknownOption(PermissionMode)(value)),
          }),
        ),
      PickedEffort: ($, { value }) =>
        $.run(
          saveControls($.props, {
            effort: Option.getOrNull(Schema.decodeUnknownOption(Effort)(value)),
          }),
        ),
      Saved: ($, { ok }) =>
        ok ? $.model : $.emit(ModesEvents.Failed({ reason: "Could not save. Try again." })),
    },
    view: (h) =>
      AsyncResult.match(h.queries.view, {
        onInitial: () => h.span,
        onFailure: () => h.span,
        onSuccess: ({ value }) => {
          const { mode, effort } = resolveControls(value.general, value.project, value.chat);

          return h.div.class("foot-modes").children(
            ChoiceMenu(h, {
              key: "effort",
              props: {
                id: "effort",
                choices: EFFORT_CHOICES,
                current: effort ?? "",
                shown: effort === null ? "Default effort" : EFFORT_LABELS[effort],
                ariaLabel: "Effort",
              },
              onEmit: {
                Picked: ({ value: picked }) => ModesMessage.PickedEffort({ value: picked }),
              },
            }),
            ChoiceMenu(h, {
              key: "mode",
              props: {
                id: "mode",
                choices: MODE_CHOICES,
                current: mode,
                shown: modeLabel[mode],
                ariaLabel: "Permission mode",
              },
              onEmit: { Picked: ({ value: picked }) => ModesMessage.PickedMode({ value: picked }) },
            }),
          );
        },
      }),
  })
  .pipe(Component.provide([GetControls.layer, SetControls.layer]));

/* ---------- The plus menu ---------- */

const PlusMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Closed: {},
  OpenedTools: {},
  Focused: {},
  PickedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  Started: { text: Schema.String },
});

const PlusEvents = UiSchema.TaggedEnum({
  Files: { files: Schema.Array(Schema.instanceOf(File)) },
  /** Text that opens one of the message box's lists. */
  Started: { text: Schema.String },
});

const PlusPanel = Html.ref("PlusPanel", "div");

/** Everything a message can take with it: files, skills, resources, and which tools are on. */
export const PlusMenu = Html.component({
  name: "PlusMenu",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    /** Null before the chat exists: then there are only files to add. */
    threadId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ open: Schema.NullOr(Schema.Literals(["menu", "tools"])) }),
  message: PlusMessage,
  events: PlusEvents,
  queries: {
    project: {
      query: GetProject,
      args: ({ props, model }) =>
        props.projectId === null || model.open !== "tools"
          ? undefined
          : { projectId: ProjectId.make(props.projectId) },
    },
    customization: {
      query: ListCustomizations,
      args: ({ props, model }) =>
        props.projectId === null || model.open !== "tools"
          ? undefined
          : { projectId: ProjectId.make(props.projectId) },
    },
  },
})
  .make({
    init: () => ({ open: null }),
    update: {
      Toggled: ($) =>
        $.model.open === null
          ? $.evolve({ open: "menu" as const }).run(
              HtmlCommand.focus(PlusPanel, () => PlusMessage.Focused(), { preventScroll: true }),
            )
          : $.evolve({ open: null }),
      Closed: ($) => $.evolve({ open: null }),
      OpenedTools: ($) =>
        $.evolve({ open: "tools" as const }).run(
          HtmlCommand.focus(PlusPanel, () => PlusMessage.Focused(), { preventScroll: true }),
        ),
      Focused: ($) => $.model,
      PickedFiles: ($, { files }) => $.evolve({ open: null }).emit(PlusEvents.Files({ files })),
      Started: ($, { text }) => $.evolve({ open: null }).emit(PlusEvents.Started({ text })),
    },
    view: (h, model) => {
      const { projectId, threadId } = h.props;

      const files = h.input
        .attr("type", "file")
        .attr("multiple", "multiple")
        .class("composer-file-input")
        .value("")
        .on("change", ({ files: picked }) => PlusMessage.PickedFiles({ files: picked }));

      // With one thing to add, the button is that thing.
      if (projectId === null || threadId === null)
        return h.label
          .class("icon-button composer-attach")
          .attr("aria-label", "Add files or images")
          .attr("title", "Add files or images")
          .children(icon(h, "plus", 17), files);

      const start = (text: string, label: string) =>
        h.button
          .class("model-menu-row")
          .attr("type", "button")
          .attr("role", "menuitem")
          .on("click", PlusMessage.Started({ text }))
          .children(
            h.span.class("model-menu-name").children(label),
            h.kbd.class("model-menu-key").children(text),
          );

      const panel = h.div
        .ref(PlusPanel)
        .attr("tabindex", "-1")
        .on("keydown", ({ key }) => (key === "Escape" ? PlusMessage.Closed() : undefined));

      const menu = () =>
        panel
          .class("model-menu-panel plus-panel")
          .attr("role", "menu")
          .attr("aria-label", "Add to this message")
          .children(
            h.label
              .class("model-menu-row plus-files")
              .children(h.span.class("model-menu-name").children("Files or images"), files),
            start("/", "Skills and commands"),
            start("@", "Files and resources"),
            h.div.class("model-menu-divider").attr("role", "separator"),
            h.button
              .class("model-menu-row")
              .attr("type", "button")
              .attr("role", "menuitem")
              .on("click", PlusMessage.OpenedTools())
              .children(
                h.span.class("model-menu-name").children("Tools and connections"),
                h.span.class("model-menu-chevron").children(icon(h, "chevronRight", 14, 2)),
              ),
          );

      const tools = () =>
        panel
          .class("tools-popover")
          .attr("role", "dialog")
          .attr("aria-label", "Tools and connections")
          .children(
            ControlsEditor(h, {
              key: `ctl-${threadId}`,
              props: {
                scope: "chat",
                projectId,
                threadId,
                servers: AsyncResult.match(h.queries.project, {
                  onInitial: () => [],
                  onFailure: () => [],
                  onSuccess: ({ value }) => value.mcp,
                }),
                skills: skillNames(h.queries.customization),
                compact: true,
              },
            }),
          );

      return h.div.class("plus-menu").children(
        h.button
          .class("icon-button composer-attach")
          .attr("type", "button")
          .attr("aria-label", "Add files, skills or tools")
          .attr("title", "Add files, skills or tools")
          .attr("aria-haspopup", "menu")
          .attr("aria-expanded", model.open === null ? "false" : "true")
          .on("click", PlusMessage.Toggled())
          .children(icon(h, "plus", 17)),
        model.open === null
          ? null
          : h.button
              .class("model-menu-scrim")
              .attr("type", "button")
              .attr("tabindex", "-1")
              .attr("aria-label", "Close")
              .on("click", PlusMessage.Closed()),
        model.open === "menu" ? menu() : null,
        model.open === "tools" ? tools() : null,
      );
    },
  })
  .pipe(Component.provide([GetProject.layer, ListCustomizations.layer]));

/* ---------- Usage ---------- */

/** Share of the window above which the chat says that the context is almost full. */
const CONTEXT_WARN = 0.8;

const shareOf = (context: ContextUsage) =>
  context.windowTokens === null || context.windowTokens <= 0
    ? null
    : Math.min(1, context.usedTokens / context.windowTokens);

/** Whether the next turns may not fit in the model's context. */
export const isAlmostFull = (context: ContextUsage | undefined) =>
  context !== undefined && (shareOf(context) ?? 0) >= CONTEXT_WARN;

const UsageMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Closed: {},
  Focused: {},
  ClickedCompact: {},
});

const UsageEvents = UiSchema.TaggedEnum({ Compact: {} });

const UsagePanel = Html.ref("UsagePanel", "div");

const RADIUS = 7;

const LENGTH = 2 * Math.PI * RADIUS;

/** A gray ring for how full the context is; its panel has the numbers. */
export const UsageRing = Html.component({
  name: "UsageRing",
  props: Schema.Struct({
    context: Schema.NullOr(ContextUsage),
    spend: Schema.NullOr(ThreadSpend),
    credentialId: Schema.NullOr(Schema.String),
    runsHref: Schema.String,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: UsageMessage,
  events: UsageEvents,
  queries: {
    plans: {
      query: ListPlanUsage,
      args: ({ model }) => (model.open ? { refresh: false } : undefined),
    },
  },
})
  .make({
    init: () => ({ open: false }),
    update: {
      Toggled: ($) =>
        $.model.open
          ? $.evolve({ open: false })
          : $.evolve({ open: true }).run(
              HtmlCommand.focus(UsagePanel, () => UsageMessage.Focused(), { preventScroll: true }),
            ),
      Closed: ($) => $.evolve({ open: false }),
      Focused: ($) => $.model,
      ClickedCompact: ($) => $.evolve({ open: false }).emit(UsageEvents.Compact()),
    },
    view: (h, model) => {
      const { context, spend } = h.props;
      const share = context === null ? 0 : (shareOf(context) ?? 0);

      const plan = AsyncResult.getOrElse(h.queries.plans, (): ReadonlyArray<PlanUsage> => []).find(
        (item) => item.credentialId === h.props.credentialId,
      );

      const line = (label: string, value: string) =>
        h.div
          .key(label)
          .class("usage-line")
          .children(h.span.children(label), h.span.class("usage-value").children(value));

      return h.div.class("model-menu").children(
        h.button
          .class("foot-button foot-usage")
          .attr("type", "button")
          .attr("aria-label", "Usage")
          .attr("title", "Usage")
          .attr("aria-expanded", model.open ? "true" : "false")
          .on("click", UsageMessage.Toggled())
          .children(
            h.svg
              .attrs({
                width: "14",
                height: "14",
                viewBox: "0 0 18 18",
                fill: "none",
                "stroke-width": "2.2",
                "aria-hidden": "true",
              })
              .children(
                h.circle.attrs({ cx: "9", cy: "9", r: String(RADIUS), stroke: "var(--track)" }),
                h.circle.attrs({
                  cx: "9",
                  cy: "9",
                  r: String(RADIUS),
                  stroke: "currentColor",
                  "stroke-dasharray": `${(share * LENGTH).toFixed(2)} ${LENGTH.toFixed(2)}`,
                  transform: "rotate(-90 9 9)",
                }),
              ),
          ),
        model.open
          ? h.button
              .class("model-menu-scrim")
              .attr("type", "button")
              .attr("tabindex", "-1")
              .attr("aria-label", "Close")
              .on("click", UsageMessage.Closed())
          : null,
        model.open
          ? h.div
              .ref(UsagePanel)
              .class("model-menu-panel usage-panel")
              .attr("role", "dialog")
              .attr("aria-label", "Usage")
              .attr("tabindex", "-1")
              .on("keydown", ({ key }) => (key === "Escape" ? UsageMessage.Closed() : undefined))
              .children(
                line(
                  "Context used",
                  context === null
                    ? "None yet"
                    : context.windowTokens === null
                      ? tokenCount(context.usedTokens)
                      : `${tokenCount(context.usedTokens)} of ${tokenCount(context.windowTokens)}`,
                ),
                h.div
                  .class("plan-meter")
                  .attr("aria-hidden", "true")
                  .children(
                    h.div
                      .class("plan-meter-fill")
                      .attr("style", `width: ${Math.round(share * 100)}%`),
                  ),
                h.a
                  .class("usage-line")
                  .attr("href", h.props.runsHref)
                  .children(
                    h.span.children("This chat"),
                    h.span.class("usage-value").children(money(spend?.costUsd ?? 0)),
                  ),
                ...(plan?.windows ?? []).map((window) =>
                  line(`${window.label} limit`, `${Math.round(100 - window.usedPercent)}% left`),
                ),
                plan === undefined || plan.balance === null
                  ? null
                  : line("Balance", `${money(plan.balance.remainingUsd)} left`),
                h.button
                  .class("button usage-compact")
                  .attr("type", "button")
                  .disabled(context === null)
                  .on("click", UsageMessage.ClickedCompact())
                  .children("Compact"),
              )
          : null,
      );
    },
  })
  .pipe(Component.provide([ListPlanUsage.layer]));
