import { ProjectId } from "@farstep/contract/Ids";
import { ContextUsage, ThreadSpend } from "@farstep/contract/Thread";
import type { PlanUsage, UsageWindow } from "@farstep/contract/Usage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { GetProject, ListCustomizations, ListPlanUsage, RefreshPlanUsage } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import type { MenuRow, SlashItem } from "../ui/Slash.ts";
import { creditCount, money, tokenCount } from "../ui/View.ts";
import { ControlsEditor, skillNames } from "./Controls.ts";

/**
 * What goes with a message box: the plus menu in it, and below it, as small plain text,
 * the model with its effort, and a ring for how much of the plan's weekly limit is used.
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

/** Puts the keys in the message box of Home. */
export const FocusNewChat = Command.make("farstep/FocusNewChat", {}, () =>
  Effect.sync(() => {
    const input = globalThis.document.querySelector<HTMLTextAreaElement>(
      ".new-chat .composer-input",
    );

    if (input !== null) toEnd(input);
  }),
);

/* ---------- The / and @ menu ---------- */

export const slashMenu = <Msg>(
  h: Html.H<Msg>,
  rows: ReadonlyArray<MenuRow>,
  active: number,
  pick: (item: SlashItem) => Msg,
) =>
  h.div
    .class("slash-menu")
    .attr("role", "listbox")
    .attr("aria-label", "Commands and resources")
    .children(
      rows.flatMap((row, index) => [
        index === 0 || rows[index - 1]?.group !== row.group
          ? h.div.key(`g-${row.group}-${index}`).class("slash-group").children(row.group)
          : null,
        h.button
          .key(row.key)
          .class("slash-row", index === active && "slash-row-on")
          .attr("type", "button")
          .attr("role", "option")
          .attr("aria-selected", index === active ? "true" : "false")
          .on("mousedown", pick(row.item), { preventDefault: true })
          .children(
            h.span.class("slash-label").children(row.label),
            h.span.class("slash-detail").children(row.detail),
          ),
      ]),
    );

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
    /** A thread with a workspace, where a person can run commands. */
    shell: Schema.Boolean,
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
            h.props.shell ? start("!", "Run a command") : null,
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
                projectId,
                threadId,
                servers: AsyncResult.match(h.queries.project, {
                  onInitial: () => [],
                  onFailure: () => [],
                  onSuccess: ({ value }) => value.mcp,
                }),
                skills: skillNames(h.queries.customization),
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

/** Percent of a plan's limit from which it shows in red, as on the Usage page. */
const LIMIT_WARN = 90;

/**
 * The limit that the ring shows: the weekly one for all models, else the one that names the
 * model, such as "Gemini, Weekly". A plan with no weekly limit shows its first one.
 */
const ringWindow = (windows: ReadonlyArray<UsageWindow>, model: string) => {
  const weekly = windows.filter(({ label }) => label.includes("Weekly"));

  const names = ({ label }: UsageWindow) =>
    label
      .toLowerCase()
      .split(/[, ]+/)
      .some((word) => model.toLowerCase().includes(word));

  return (
    weekly.find(({ label }) => label === "Weekly") ?? weekly.find(names) ?? weekly[0] ?? windows[0]
  );
};

/** From 0 to 100. A reading from before the reset says nothing about the new week. */
const usedPercent = (window: UsageWindow) =>
  window.resetsAt !== null && window.resetsAt <= Date.now() ? 0 : window.usedPercent;

/** "Weekly limit"; OpenRouter's "Key limit" has the word already. */
const limitName = ({ label }: UsageWindow) => (label.includes("limit") ? label : `${label} limit`);

const UsageMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Read: {},
  Closed: {},
  Focused: {},
  ClickedCompact: {},
  ClickedInspect: {},
});

const UsageEvents = UiSchema.TaggedEnum({ Compact: {}, Inspect: {} });

const UsagePanel = Html.ref("UsagePanel", "div");

const RADIUS = 7;

const LENGTH = 2 * Math.PI * RADIUS;

/**
 * A ring for how much of the plan's weekly limit is used; its panel has the numbers. A plan with
 * no limit, such as an API key, shows how full the context is, in gray.
 */
export const UsageRing = Html.component({
  name: "UsageRing",
  props: Schema.Struct({
    context: Schema.NullOr(ContextUsage),
    spend: Schema.NullOr(ThreadSpend),
    credentialId: Schema.NullOr(Schema.String),
    model: Schema.NullOr(Schema.String),
    runsHref: Schema.String,
    /** A project chat has nothing to compact: each message starts a new session. */
    compacts: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: UsageMessage,
  events: UsageEvents,
  queries: {
    plans: { query: ListPlanUsage, args: () => ({ refresh: false, glance: true }) },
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
              // The full reading: the ring's own query then shows it.
              RefreshPlanUsage.make({ refresh: false }).pipe(
                Command.match({
                  onSuccess: () => UsageMessage.Read(),
                  onFailure: () => UsageMessage.Read(),
                }),
              ),
            ),
      Read: ($) => $.model,
      Closed: ($) => $.evolve({ open: false }),
      Focused: ($) => $.model,
      ClickedCompact: ($) => $.evolve({ open: false }).emit(UsageEvents.Compact()),
      ClickedInspect: ($) => $.evolve({ open: false }).emit(UsageEvents.Inspect()),
    },
    view: (h, model) => {
      const { context, spend } = h.props;
      const share = context === null ? 0 : (shareOf(context) ?? 0);

      const plan = AsyncResult.getOrElse(h.queries.plans, (): ReadonlyArray<PlanUsage> => []).find(
        (item) => item.credentialId === h.props.credentialId,
      );

      const limit = ringWindow(plan?.windows ?? [], h.props.model ?? "");

      const ring =
        limit !== undefined
          ? {
              share: usedPercent(limit) / 100,
              title: `${limitName(limit)}: ${Math.round(usedPercent(limit))}% used`,
              tone: usedPercent(limit) >= LIMIT_WARN ? "low" : "plan",
            }
          : plan !== undefined && context !== null
            ? { share, title: `Context: ${Math.round(share * 100)}% used`, tone: "" }
            : { share: 0, title: "Usage", tone: "" };

      const meter = (key: string, percent: number, tone: string) =>
        h.div
          .key(`${key}-meter`)
          .class("plan-meter")
          .attr("aria-hidden", "true")
          .children(
            h.div.class(`plan-meter-fill ${tone}`).attr("style", `width: ${Math.round(percent)}%`),
          );

      const line = (label: string, value: string) =>
        h.div
          .key(label)
          .class("usage-line")
          .children(h.span.children(label), h.span.class("usage-value").children(value));

      return h.div.class("model-menu").children(
        h.button
          .class(`foot-button foot-usage ${ring.tone}`)
          .attr("type", "button")
          .attr("aria-label", ring.title)
          .attr("title", ring.title)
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
                  "stroke-dasharray": `${(ring.share * LENGTH).toFixed(2)} ${LENGTH.toFixed(2)}`,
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
                ...(plan?.windows ?? []).flatMap((window) => [
                  line(limitName(window), `${Math.round(usedPercent(window))}% used`),
                  meter(
                    window.label,
                    usedPercent(window),
                    usedPercent(window) >= LIMIT_WARN ? "low" : "",
                  ),
                ]),
                line(
                  "Context used",
                  context === null
                    ? "None yet"
                    : context.windowTokens === null
                      ? tokenCount(context.usedTokens)
                      : `${tokenCount(context.usedTokens)} of ${tokenCount(context.windowTokens)}`,
                ),
                meter("context", share * 100, "context"),
                h.button
                  .class("usage-line usage-inspect")
                  .attr("type", "button")
                  .on("click", UsageMessage.ClickedInspect())
                  .children("What fills it", icon(h, "chevronRight", 12, 2.4)),
                h.a
                  .class("usage-line")
                  .attr("href", h.props.runsHref)
                  .children(
                    h.span.children("This chat"),
                    h.span.class("usage-value").children(money(spend?.costUsd ?? 0)),
                  ),
                spend?.containerUsd === undefined
                  ? null
                  : line("Its container", money(spend.containerUsd)),
                plan === undefined || plan.balance === null
                  ? null
                  : line("Balance", `${money(plan.balance.remainingUsd)} left`),
                plan?.credits === undefined || plan.credits === null
                  ? null
                  : line("Credits", `${creditCount(plan.credits)} left`),
                h.props.compacts
                  ? h.button
                      .class("button usage-compact")
                      .attr("type", "button")
                      .disabled(context === null)
                      .on("click", UsageMessage.ClickedCompact())
                      .children("Compact")
                  : null,
              )
          : null,
      );
    },
  })
  .pipe(Component.provide([ListPlanUsage.layer, RefreshPlanUsage.layer]));
