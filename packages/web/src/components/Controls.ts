import {
  ALWAYS_ASKED,
  ALWAYS_ASKED_LABELS,
  type Controls,
  type ControlsPatch,
  ControlsScope,
  type ControlsView,
  Effort,
  EFFORT_LABELS,
  mcpToolKey,
  resolveControls,
  PLAN_KEY,
  TOOL_KEYS,
  ToolRule,
} from "@farstep/contract/Controls";
import { GENERAL_SCOPE, type ProjectCustomization } from "@farstep/contract/Customization";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { McpConnection } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema, type View } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import {
  AnswerApproval,
  GetControls,
  GetProject,
  ListCustomizations,
  SetControls,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { segments, settingsRow, settingsSection, toggle } from "../ui/Settings.ts";
import { FocusField } from "./Focus.ts";

/* ---------- Words ---------- */

const ruleLabel: Record<ToolRule, string> = { allow: "Allow", ask: "Ask", deny: "Off" };

const scopeLabel: Record<ControlsScope, string> = {
  general: "Settings",
  project: "project",
  chat: "this chat",
};

/** Which layer set a value: the one nearest the chat that has it. */
const sourceOf = (view: ControlsView, has: (layer: Controls) => boolean): ControlsScope | null => {
  if (view.chat !== null && has(view.chat)) return "chat";

  if (view.project !== null && has(view.project)) return "project";

  return has(view.general) ? "general" : null;
};

const layerOf = (view: ControlsView, scope: ControlsScope) => {
  const layers = { general: view.general, project: view.project, chat: view.chat };

  return layers[scope];
};

const scopeHint: Record<ControlsScope, string> = {
  general: "Defaults for every project and chat.",
  project: "Defaults for this project's threads. Each chat can change them.",
  chat: "Only this chat. Changes apply from the next message.",
};

/* ---------- Editor ---------- */

const EditorMessage = UiSchema.TaggedEnum({
  ToggledWebSearch: { on: Schema.Boolean },
  ToggledSkills: { on: Schema.Boolean },
  ToggledSkill: { name: Schema.String, on: Schema.Boolean },
  ToggledServer: { name: Schema.String, on: Schema.Boolean },
  PickedRule: { key: Schema.String, rule: Schema.String },
  ExpandedServer: { name: Schema.String },
  ClearedLayer: {
    servers: Schema.Array(Schema.String),
    rules: Schema.Array(Schema.String),
    skill: Schema.Array(Schema.String),
  },
  Saved: { ok: Schema.Boolean },
});

type EditorMsg = typeof EditorMessage.Type;

type H = Html.H<EditorMsg>;

const switchButton = (h: H, label: string, on: boolean, message: EditorMsg) =>
  h.button
    .class("switch", on && "on")
    .attr("type", "button")
    .attr("role", "switch")
    .attr("aria-checked", on ? "true" : "false")
    .attr("aria-label", label)
    .on("click", message)
    .children(h.span.class("switch-knob"));

const ruleSelect = (h: H, key: string, label: string, own: ToolRule | undefined) =>
  h.select
    .class("controls-rule")
    .attr("aria-label", `${label}: rule`)
    .on("change", ({ value }) => EditorMessage.PickedRule({ key, rule: value }))
    .children(
      h.option
        .attr("value", "")
        .selected(own === undefined)
        .children("Default"),
      ToolRule.literals.map((rule) =>
        h.option
          .key(rule)
          .attr("value", rule)
          .selected(own === rule)
          .children(ruleLabel[rule]),
      ),
    );

const fromNote = (h: H, scope: ControlsScope, source: ControlsScope | null) =>
  source === null || source === scope
    ? null
    : h.span.class("controls-from").children(`from ${scopeLabel[source]}`);

const row = (
  h: H,
  key: string,
  label: string,
  hint: string | null,
  ...controls: ReadonlyArray<View.Input<EditorMsg, never>>
) =>
  h.div
    .key(key)
    .class("controls-row")
    .children(
      h.div
        .class("controls-row-text")
        .children(
          h.span.class("controls-row-label").children(label),
          hint === null ? null : h.span.class("controls-row-hint").children(hint),
        ),
      ...controls,
    );

interface Target {
  readonly scope: ControlsScope;
  readonly projectId: string | null;
  readonly threadId: string | null;
}

/** Save a change to one layer. */
const save = (target: Target, patch: ControlsPatch) =>
  SetControls.make({
    scope: target.scope,
    projectId: target.projectId === null ? null : ProjectId.make(target.projectId),
    threadId: target.threadId === null ? null : ThreadId.make(target.threadId),
    patch,
  }).pipe(
    Command.match({
      onSuccess: () => EditorMessage.Saved({ ok: true }),
      onFailure: () => EditorMessage.Saved({ ok: false }),
    }),
  );

/**
 * Every control for one layer. Each change saves at once. A value set in a lower
 * layer shows where it came from; Default hands the choice back to it.
 */
export const ControlsEditor = Html.component({
  name: "ControlsEditor",
  props: Schema.Struct({
    scope: ControlsScope,
    projectId: Schema.NullOr(Schema.String),
    threadId: Schema.NullOr(Schema.String),
    /** The project's MCP connections; empty in Settings. */
    servers: Schema.Array(McpConnection),
    /** The project's skill names; empty in Settings. */
    skills: Schema.Array(Schema.String),
    compact: Schema.Boolean,
  }),
  model: Schema.Struct({
    open: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: EditorMessage,
  queries: {
    view: {
      query: GetControls,
      args: ({ props }) => ({
        projectId: props.projectId === null ? null : ProjectId.make(props.projectId),
        threadId: props.threadId === null ? null : ThreadId.make(props.threadId),
      }),
    },
  },
})
  .make({
    init: () => ({ open: null, error: null }),
    update: {
      ToggledWebSearch: ($, { on }) => $.run(save($.props, { webSearch: on })),
      ToggledSkills: ($, { on }) => $.run(save($.props, { skills: on })),
      ToggledSkill: ($, { name, on }) => $.run(save($.props, { skill: { [name]: on } })),
      ToggledServer: ($, { name, on }) => $.run(save($.props, { servers: { [name]: on } })),
      PickedRule: ($, { key, rule }) => {
        const decoded = Option.getOrNull(Schema.decodeUnknownOption(ToolRule)(rule));

        return $.run(save($.props, { rules: { [key]: decoded } }));
      },
      ExpandedServer: ($, { name }) => $.evolve({ open: (open) => (open === name ? null : name) }),
      ClearedLayer: ($, { servers, rules, skill }) => {
        const patch: ControlsPatch = {
          webSearch: null,
          skills: null,
          skill: Object.fromEntries(skill.map((name) => [name, null])),
          servers: Object.fromEntries(servers.map((name) => [name, null])),
          rules: Object.fromEntries(rules.map((key) => [key, null])),
        };

        // A project's efforts are set beside its models, not here.
        return $.run(
          save($.props, $.props.scope === "project" ? patch : { ...patch, effort: null }),
        );
      },
      Saved: ($, { ok }) => $.evolve({ error: ok ? null : "Could not save. Try again." }),
    },
    view: (h, model) =>
      AsyncResult.match(h.queries.view, {
        onInitial: () => h.p.class("muted").children("Loading controls"),
        onFailure: () => h.p.class("bad").children("Controls could not be loaded."),
        onSuccess: ({ value: view }) => {
          const props = h.props;
          const scope = props.scope;
          const own = layerOf(view, scope) ?? {};
          const effective = resolveControls(view.general, view.project, view.chat);
          const searchSource = sourceOf(view, (layer) => layer.webSearch !== undefined);
          const skillsSource = sourceOf(view, (layer) => layer.skills !== undefined);
          const active = props.servers.filter((server) => server.status !== "pending");

          return h.div.class("controls", props.compact && "compact").children(
            h.div
              .class("controls-section")
              .children(
                h.div
                  .class("controls-section-head")
                  .children(h.span.class("controls-section-title").children("Capabilities")),
                row(
                  h,
                  "web",
                  "Web search",
                  props.compact ? null : "Search the web and read pages.",
                  fromNote(h, scope, searchSource),
                  switchButton(
                    h,
                    "Web search",
                    effective.webSearch,
                    EditorMessage.ToggledWebSearch({ on: !effective.webSearch }),
                  ),
                ),
                row(
                  h,
                  "skills",
                  "Skills",
                  props.compact ? null : "Agents load the project's skills when a task fits.",
                  fromNote(h, scope, skillsSource),
                  switchButton(
                    h,
                    "Skills",
                    effective.skills,
                    EditorMessage.ToggledSkills({ on: !effective.skills }),
                  ),
                ),
              ),

            props.skills.length === 0 || !effective.skills
              ? null
              : h.div.class("controls-tools").children(
                  props.skills.map((name) => {
                    const on = effective.skill[name] ?? true;

                    return row(
                      h,
                      `skill-${name}`,
                      name,
                      null,
                      fromNote(
                        h,
                        scope,
                        sourceOf(view, (layer) => layer.skill?.[name] !== undefined),
                      ),
                      switchButton(h, name, on, EditorMessage.ToggledSkill({ name, on: !on })),
                    );
                  }),
                ),

            active.length === 0
              ? null
              : h.div.class("controls-section").children(
                  h.div
                    .class("controls-section-head")
                    .children(h.span.class("controls-section-title").children("Connectors")),
                  ...active.map((server) => {
                    const on = effective.servers[server.name] ?? true;
                    const expanded = model.open === server.name;
                    const tools = server.tools ?? [];

                    return h.div
                      .key(server.name)
                      .class("controls-server", !on && "off")
                      .children(
                        h.div.class("controls-row").children(
                          h.button
                            .class("controls-expand")
                            .attr("type", "button")
                            .attr("aria-expanded", expanded ? "true" : "false")
                            .disabled(tools.length === 0)
                            .on("click", EditorMessage.ExpandedServer({ name: server.name }))
                            .children(
                              h.span
                                .class("mono-tile")
                                .attr("aria-hidden", "true")
                                .children(server.name.slice(0, 2).toUpperCase()),
                              h.span.class("controls-row-label").children(server.name),
                              h.span
                                .class("controls-row-hint")
                                .children(
                                  server.status === "expired"
                                    ? "needs sign-in"
                                    : `${tools.length} tool${tools.length === 1 ? "" : "s"}`,
                                ),
                              tools.length === 0 ? null : icon(h, "chevronDown", 14),
                            ),
                          fromNote(
                            h,
                            scope,
                            sourceOf(view, (layer) => layer.servers?.[server.name] !== undefined),
                          ),
                          switchButton(
                            h,
                            server.name,
                            on,
                            EditorMessage.ToggledServer({ name: server.name, on: !on }),
                          ),
                        ),
                        expanded && on
                          ? h.div.class("controls-tools").children(
                              tools.map((tool) => {
                                const key = mcpToolKey(server.name, tool);

                                return row(
                                  h,
                                  key,
                                  tool,
                                  null,
                                  fromNote(
                                    h,
                                    scope,
                                    sourceOf(view, (layer) => layer.rules?.[key] !== undefined),
                                  ),
                                  ruleSelect(h, key, tool, own.rules?.[key]),
                                );
                              }),
                            )
                          : null,
                      );
                  }),
                ),

            h.div.class("controls-section").children(
              h.div
                .class("controls-section-head")
                .children(h.span.class("controls-section-title").children("Built-in tools")),
              ...Object.entries(TOOL_KEYS).map(([key, label]) =>
                row(
                  h,
                  key,
                  label,
                  null,
                  fromNote(
                    h,
                    scope,
                    sourceOf(view, (layer) => layer.rules?.[key] !== undefined),
                  ),
                  ruleSelect(h, key, label, own.rules?.[key]),
                ),
              ),
            ),

            h.div.class("controls-foot").children(
              model.error === null
                ? h.span.class("controls-row-hint").children(scopeHint[scope])
                : h.span.class("save-notice bad").attr("role", "alert").children(model.error),
              Object.keys(own).every((key) => scope === "project" && key === "effort") ||
                scope === "general"
                ? null
                : h.button
                    .class("link-button")
                    .attr("type", "button")
                    .on(
                      "click",
                      EditorMessage.ClearedLayer({
                        servers: Object.keys(own.servers ?? {}),
                        rules: Object.keys(own.rules ?? {}),
                        skill: Object.keys(own.skill ?? {}),
                      }),
                    )
                    .children("Reset to defaults"),
            ),
          );
        },
      }),
  })
  .pipe(Component.provide([GetControls.layer, SetControls.layer]));

/** The project's skill names, from its `.claude/` folder. */
export const skillNames = (result: AsyncResult.AsyncResult<ProjectCustomization, unknown>) =>
  AsyncResult.getOrElse(result, (): ProjectCustomization | null => null)
    ?.items.filter((item) => item.kind === "skill")
    .map((item) => item.name) ?? [];

/* ---------- Settings pages ---------- */

const PageMessage = UiSchema.TaggedEnum({});

const saveGeneral = <M>(patch: ControlsPatch, saved: (result: { readonly ok: boolean }) => M) =>
  SetControls.make({ scope: "general", projectId: null, threadId: null, patch }).pipe(
    Command.match({
      onSuccess: () => saved({ ok: true }),
      onFailure: () => saved({ ok: false }),
    }),
  );

const generalQuery = {
  query: GetControls,
  args: () => ({ projectId: null, threadId: null }),
};

const generalOf = (result: AsyncResult.AsyncResult<ControlsView, unknown>): Controls =>
  AsyncResult.getOrElse(result, (): ControlsView | null => null)?.general ?? {};

const notSaved = <M>(h: Html.H<M>, failed: boolean) =>
  failed
    ? h.p
        .key("failed")
        .class("bad st-note")
        .attr("role", "alert")
        .children("Could not save. Try again.")
    : null;

/** Both web tools go on and off together, with the old switch for web search. */
const WEB_KEYS = ["web_search", "web_fetch"];

interface RuleRow {
  readonly label: string;
  readonly keys: ReadonlyArray<string>;
}

const ruleGroups: ReadonlyArray<{ readonly title: string; readonly rows: ReadonlyArray<RuleRow> }> =
  [
    {
      title: "Workspace",
      rows: [
        { label: "Run commands", keys: ["bash"] },
        { label: "Change files", keys: ["edit"] },
        { label: "Read files", keys: ["read"] },
        { label: "Search the web and read pages", keys: WEB_KEYS },
        { label: "Run small programs that call tools", keys: ["code_mode"] },
      ],
    },
    {
      title: "GitHub and Linear",
      rows: [
        { label: "Read GitHub", keys: ["github"] },
        { label: "Change GitHub", keys: ["github_write"] },
        { label: "Read Linear", keys: ["linear"] },
        { label: "Change Linear", keys: ["linear_write"] },
      ],
    },
  ];

const isWeb = (keys: ReadonlyArray<string>) => keys.some((key) => WEB_KEYS.includes(key));

/** The rule of a row, or null when its keys have different ones. */
const ruleOf = (own: Controls, keys: ReadonlyArray<string>): ToolRule | null => {
  if (isWeb(keys) && own.webSearch === false) return "deny";

  const rules = new Set(keys.map((key) => own.rules?.[key] ?? "allow"));
  const [rule] = rules;

  return rules.size === 1 && rule !== undefined ? rule : null;
};

const RulesMessage = UiSchema.TaggedEnum({
  PickedRule: { keys: Schema.Array(Schema.String), rule: ToolRule },
  Saved: { ok: Schema.Boolean },
});

/** Settings > Tools: what every agent may do. A project or a chat can change it for itself. */
export const ToolRules = Html.component({
  name: "ToolRules",
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: RulesMessage,
  queries: { view: generalQuery },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      PickedRule: ($, { keys, rule }) => {
        // Allow is what a tool does with no rule.
        const rules = Object.fromEntries(keys.map((key) => [key, rule === "allow" ? null : rule]));

        return $.run(
          saveGeneral(
            isWeb(keys) ? { webSearch: rule !== "deny", rules } : { rules },
            RulesMessage.Saved,
          ),
        );
      },
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const own = generalOf(h.queries.view);
      const loaded = AsyncResult.isSuccess(h.queries.view);

      return h.div.class("st-page").children(
        ...ruleGroups.map((group, index) =>
          settingsSection(
            h,
            group.title,
            ...group.rows.map((item) =>
              settingsRow(
                h,
                { label: item.label },
                loaded
                  ? segments(
                      h,
                      item.label,
                      ToolRule.literals.map((rule) => [rule, ruleLabel[rule]] as const),
                      ruleOf(own, item.keys),
                      (rule) => RulesMessage.PickedRule({ keys: item.keys, rule }),
                    )
                  : null,
              ),
            ),
            index === 0
              ? h.p
                  .class("st-note")
                  .children(
                    "Agents always ask before they merge a change or edit a project's settings.",
                  )
              : null,
          ),
        ),
        notSaved(h, model.failed),
      );
    },
  })
  .pipe(Component.provide([GetControls.layer, SetControls.layer]));

const ThinkingMessage = UiSchema.TaggedEnum({
  PickedEffort: { effort: Schema.String },
  Saved: { ok: Schema.Boolean },
});

/** Settings > Models: how long agents think, unless a project or a chat says otherwise. */
export const ThinkingSection = Html.component({
  name: "ThinkingSection",
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: ThinkingMessage,
  queries: { view: generalQuery },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      PickedEffort: ($, { effort }) =>
        $.run(
          saveGeneral(
            { effort: Option.getOrNull(Schema.decodeUnknownOption(Effort)(effort)) },
            ThinkingMessage.Saved,
          ),
        ),
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const { effort } = generalOf(h.queries.view);

      return h.div.class("st-page").children(
        settingsSection(
          h,
          "Thinking",
          settingsRow(
            h,
            {
              label: "How long agents think",
              sub:
                effort === undefined
                  ? "Each model uses its own default."
                  : "Longer is slower and uses more tokens.",
            },
            h.select
              .class("st-select")
              .attr("aria-label", "How long agents think")
              .on("change", ({ value }) => ThinkingMessage.PickedEffort({ effort: value }))
              .children(
                h.option
                  .key("auto")
                  .attr("value", "")
                  .selected(effort === undefined)
                  .children("Auto"),
                Effort.literals.map((level) =>
                  h.option
                    .key(level)
                    .attr("value", level)
                    .selected(effort === level)
                    .children(EFFORT_LABELS[level]),
                ),
              ),
          ),
          notSaved(h, model.failed),
        ),
      );
    },
  })
  .pipe(Component.provide([GetControls.layer, SetControls.layer]));

const SkillsMessage = UiSchema.TaggedEnum({
  ToggledSkills: { on: Schema.Boolean },
  ToggledSkill: { name: Schema.String, on: Schema.Boolean },
  ClickedOpen: {},
  Saved: { ok: Schema.Boolean },
});

const SkillsEvents = UiSchema.TaggedEnum({ Opened: {} });

/** Settings > Tools: the general skills, each with its switch. Their files are a page of their own. */
export const SkillsSummary = Html.component({
  name: "SkillsSummary",
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: SkillsMessage,
  events: SkillsEvents,
  queries: {
    view: generalQuery,
    customization: {
      query: ListCustomizations,
      args: () => ({ projectId: ProjectId.make(GENERAL_SCOPE) }),
    },
  },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      ToggledSkills: ($, { on }) =>
        $.run(saveGeneral({ skills: on ? null : false }, SkillsMessage.Saved)),
      ToggledSkill: ($, { name, on }) =>
        $.run(saveGeneral({ skill: { [name]: on ? null : false } }, SkillsMessage.Saved)),
      ClickedOpen: ($) => $.emit(SkillsEvents.Opened()),
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const own = generalOf(h.queries.view);
      const on = own.skills ?? true;
      const names = skillNames(h.queries.customization);

      const plugins =
        AsyncResult.getOrElse(h.queries.customization, (): ProjectCustomization | null => null)
          ?.settings.plugins ?? [];

      return h.div.class("st-page").children(
        settingsSection<typeof SkillsMessage.Type>(
          h,
          "Skills and plugins",
          settingsRow(
            h,
            { label: "Use skills", sub: "Agents load a skill when a task fits it." },
            toggle(h, "Use skills", on, SkillsMessage.ToggledSkills({ on: !on })),
          ),
          ...(on
            ? names.map((name) => {
                const used = own.skill?.[name] ?? true;

                return settingsRow(
                  h,
                  { key: `skill-${name}`, label: name },
                  toggle(h, name, used, SkillsMessage.ToggledSkill({ name, on: !used })),
                );
              })
            : []),
          ...plugins.map((id) =>
            settingsRow(
              h,
              { key: `plugin-${id}`, label: id },
              h.span.class("st-sub").children("Plugin"),
            ),
          ),
          notSaved(h, model.failed),
          h.div.class("button-row st-actions").children(
            h.button
              .class("button")
              .attr("type", "button")
              .on("click", SkillsMessage.ClickedOpen())
              .children(
                names.length + plugins.length === 0
                  ? "Add a skill or plugin"
                  : "Manage skills and plugins",
              ),
          ),
        ),
      );
    },
  })
  .pipe(Component.provide([GetControls.layer, SetControls.layer, ListCustomizations.layer]));

/** Project settings > Agent controls. */
export const ProjectControlsPage = Html.component({
  name: "ProjectControlsPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: PageMessage,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    customization: {
      query: ListCustomizations,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) =>
      h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Agent controls"),
                h.p
                  .class("page-sub")
                  .children(
                    "Defaults for this project's threads, on top of Settings. Each chat can change them from its Tools button.",
                  ),
              ),
          ),
        ControlsEditor(h, {
          key: `ctl-p-${h.props.projectId}`,
          props: {
            scope: "project",
            projectId: h.props.projectId,
            threadId: null,
            servers: AsyncResult.match(h.queries.project, {
              onInitial: () => [],
              onFailure: () => [],
              onSuccess: ({ value }) => value.mcp,
            }),
            skills: skillNames(h.queries.customization),
            compact: false,
          },
        }),
      ),
  })
  .pipe(Component.provide([GetProject.layer, ListCustomizations.layer]));

/* ---------- Approval card ---------- */

const ApprovalMessage = UiSchema.TaggedEnum({
  Answered: { decision: Schema.Literals(["once", "always", "deny"]) },
  /** Deny asks for a reason first; an empty one is fine. */
  ClickedDeny: {},
  ChangedReason: { text: Schema.String },
  CancelledDeny: {},
  Sent: { ok: Schema.Boolean },
});

/** The plan in a question from before plan mode was removed. It may be in a file instead. */
const PlanInput = Schema.fromJsonString(Schema.Struct({ plan: Schema.String }));

const planOf = (input: string) =>
  Option.match(Schema.decodeUnknownOption(PlanInput)(input), {
    onNone: () => "The plan is in the messages above.",
    onSome: ({ plan }) => plan,
  });

const planText = {
  once: "Plan approved",
  always: "Plan approved, edits accepted",
  deny: "Plan: changes asked",
};

const decisionText = { once: "Allowed once", always: "Allowed in this chat", deny: "Denied" };

/** Show a tool call's input as the owner reads it: a command, or a short JSON. */
const CommandInput = Schema.fromJsonString(Schema.Struct({ command: Schema.String }));

const JsonInput = Schema.fromJsonString(Schema.Json);

const inputPreview = (input: string) =>
  Option.match(Schema.decodeUnknownOption(CommandInput)(input), {
    onSome: (value) => value.command,
    onNone: () =>
      Option.match(Schema.decodeUnknownOption(JsonInput)(input), {
        onSome: (value) => JSON.stringify(value, null, 2).slice(0, 600),
        onNone: () => input.slice(0, 600),
      }),
  });

const CALL_WORDS = {
  once: "Allow once",
  always: "Allow in this chat",
  deny: "Deny",
  reason: "What to do instead (optional)",
};

const PLAN_WORDS = {
  once: "Approve",
  always: null,
  deny: "Change the plan",
  reason: "What to change",
};

const headOf = (plan: boolean, label: string, done: "once" | "always" | "deny" | null) => {
  if (plan) return done === null ? "The plan" : planText[done];

  return done === null ? `Allow: ${label}?` : `${label}: ${decisionText[done].toLowerCase()}`;
};

const answerOf = (key: string) => {
  switch (key) {
    case "1":
      return ApprovalMessage.Answered({ decision: "once" });
    case "2":
      return ApprovalMessage.Answered({ decision: "always" });
    case "3":
      return ApprovalMessage.ClickedDeny();
    default:
      return undefined;
  }
};

/** One answer, with the number key that picks it. */
const choice = (
  h: Html.H<typeof ApprovalMessage.Type>,
  label: string,
  number: number,
  look: string | null,
  answer: typeof ApprovalMessage.Type,
) =>
  h.button
    .key(label)
    .class("button", look)
    .attr("type", "button")
    .on("click", answer)
    .children(label, h.kbd.class("button-key").children(String(number)));

/** A question that comes in takes the focus, so 1, 2 and 3 answer it. Not from half a message. */
const FocusQuestion = Mount.make("FocusQuestion", {}, (card: HTMLDivElement) =>
  // On a chat that opens, the message box takes the focus first.
  Effect.map(Effect.sleep(50), () => {
    const at = globalThis.document.activeElement;
    const typing = at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement;

    if (!typing || (at.matches(".composer-input") && at.value.trim() === ""))
      card.focus({ preventScroll: true });

    return Component.noop;
  }),
);

/** An agent asked to run a tool: allow it once, for the chat, or deny it. */
export const ApprovalCard = Html.component({
  name: "ApprovalCard",
  props: Schema.Struct({
    threadId: Schema.String,
    approvalId: Schema.String,
    tool: Schema.String,
    input: Schema.String,
    done: Schema.NullOr(Schema.Literals(["once", "always", "deny"])),
  }),
  model: Schema.Struct({
    sent: Schema.NullOr(Schema.Literals(["once", "always", "deny"])),
    error: Schema.NullOr(Schema.String),
    /** What to tell the agent, while the owner denies the call. */
    reason: Schema.NullOr(Schema.String),
  }),
  message: ApprovalMessage,
})
  .make({
    init: () => ({ sent: null, error: null, reason: null }),
    update: {
      ClickedDeny: ($) => $.evolve({ reason: "" }),
      ChangedReason: ($, { text }) => $.evolve({ reason: text }),
      CancelledDeny: ($) => $.evolve({ reason: null }),
      Answered: ($, { decision }) =>
        $.evolve({ sent: decision, error: null }).run(
          AnswerApproval.make({
            threadId: ThreadId.make($.props.threadId),
            approvalId: $.props.approvalId,
            decision,
            reason: $.model.reason ?? undefined,
          }).pipe(
            Command.match({
              onSuccess: () => ApprovalMessage.Sent({ ok: true }),
              onFailure: () => ApprovalMessage.Sent({ ok: false }),
            }),
          ),
        ),
      Sent: ($, { ok }) =>
        ok ? $.model : $.evolve({ sent: null, error: "Could not send the answer." }),
    },
    view: (h, model) => {
      const props = h.props;
      const done = props.done ?? model.sent;
      const plan = props.tool === PLAN_KEY;
      const words = plan ? PLAN_WORDS : CALL_WORDS;
      const always = ALWAYS_ASKED.includes(props.tool) ? null : words.always;

      const label =
        ALWAYS_ASKED_LABELS.get(props.tool) ??
        Object.entries(TOOL_KEYS).find(([key]) => key === props.tool)?.[1] ??
        props.tool;

      const card = h.div.class("mcp-input approval", done !== null && "closed");

      const asking =
        done !== null
          ? card
          : card
              .attr("tabindex", "-1")
              .onMount(FocusQuestion())
              .on(
                "keydown",
                ({ key }) => {
                  // Without an "allow in this chat", 2 has nothing to press.
                  if (model.reason !== null || (key === "2" && always === null)) return undefined;

                  return answerOf(key);
                },
                { preventDefault: true },
              );

      return asking.children(
        h.div
          .class("mcp-input-head")
          .children(
            icon(h, plan ? "report" : "lock", 15),
            h.span.children(headOf(plan, label, done)),
          ),
        plan
          ? Markdown.view(
              h,
              MarkdownParser.parseMarkdownLenient(planOf(props.input), { islands: {} }).document,
            ).class("prose approval-plan")
          : done !== null
            ? null
            : h.pre.class("approval-input").children(inputPreview(props.input)),
        done !== null
          ? null
          : h.div.class("button-row end").children(
              model.error === null
                ? null
                : h.span.class("save-notice bad").attr("role", "alert").children(model.error),
              ...(model.reason === null
                ? [
                    choice(h, words.deny, 3, "button-quiet", ApprovalMessage.ClickedDeny()),
                    always === null
                      ? null
                      : choice(
                          h,
                          always,
                          2,
                          null,
                          ApprovalMessage.Answered({ decision: "always" }),
                        ),
                    choice(
                      h,
                      words.once,
                      1,
                      "button-primary",
                      ApprovalMessage.Answered({ decision: "once" }),
                    ),
                  ]
                : [
                    h.input
                      .key("reason")
                      .class("input approval-reason")
                      .onMount(FocusField())
                      .attr("placeholder", words.reason)
                      .attr("aria-label", words.reason)
                      .value(model.reason)
                      .on("input", ({ value }) => ApprovalMessage.ChangedReason({ text: value }))
                      .on(
                        "keydown",
                        ({ key, composing }) => {
                          if (composing) return undefined;

                          if (key === "Escape") return ApprovalMessage.CancelledDeny();

                          return key === "Enter"
                            ? ApprovalMessage.Answered({ decision: "deny" })
                            : undefined;
                        },
                        { preventDefault: true },
                      ),
                    h.button
                      .key("deny")
                      .class("button button-primary")
                      .attr("type", "button")
                      .on("click", ApprovalMessage.Answered({ decision: "deny" }))
                      .children(plan ? "Send" : "Deny"),
                  ]),
            ),
      );
    },
  })
  .pipe(Component.provide([AnswerApproval.layer]));
