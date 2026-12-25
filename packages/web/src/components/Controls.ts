import { AskCard, type AskChoice, type AskFact } from "@farstep/contract/Ask";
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
  ruleFor,
  TOOL_KEYS,
  ToolRule,
  WEB_KEYS,
  webPatch,
  webRuleOf,
} from "@farstep/contract/Controls";
import { type ProjectCustomization } from "@farstep/contract/Customization";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { GRANT_TOOL, GrantRequest } from "@farstep/contract/Merge";
import { McpConnection } from "@farstep/contract/Project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import {
  AnswerApproval,
  GetControls,
  GetProject,
  ListCustomizations,
  SetControls,
} from "../client/Rpc.ts";
import { choiceRows, factRows, FocusQuestion, pickedBy } from "../ui/AskCard.ts";
import { icon } from "../ui/Icons.ts";
import { readable } from "../ui/Readable.ts";
import { segments, settingsRow, settingsSection } from "../ui/Settings.ts";
import { clockOf } from "./Merging.ts";
import { Dropdown } from "./Dropdown.ts";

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

/* ---------- Tools ---------- */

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

/** Sets the rule of a row in one layer. Null takes it away. */
const rulePatch = (keys: ReadonlyArray<string>, rule: ToolRule | null): ControlsPatch =>
  isWeb(keys) ? webPatch(rule) : { rules: Object.fromEntries(keys.map((key) => [key, rule])) };

/* ---------- Editor ---------- */

const EditorMessage = UiSchema.TaggedEnum({
  ToggledSkills: { on: Schema.Boolean },
  ToggledGoOn: { on: Schema.Boolean },
  ToggledSkill: { name: Schema.String, on: Schema.Boolean },
  ToggledServer: { name: Schema.String, on: Schema.Boolean },
  PickedRule: { keys: Schema.Array(Schema.String), rule: Schema.String },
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

const ruleText = { ...ruleLabel, mixed: "Mixed" };

/** What a layer says about the tools of one row, or null when it says nothing. */
const layerRule = (layer: Controls, keys: ReadonlyArray<string>) =>
  isWeb(keys) ? webRuleOf(layer) : ruleFor(resolveControls(layer), keys[0] ?? "");

/** One row of tools: where its rule comes from, and the choice of this layer. */
const ruleRow = (h: H, view: ControlsView, scope: ControlsScope, { label, keys }: RuleRow) => {
  const own = layerRule(layerOf(view, scope) ?? {}, keys);
  const project = scope === "chat" && view.project !== null ? layerRule(view.project, keys) : null;
  const below = project ?? (scope === "general" ? null : layerRule(view.general, keys));

  return row(
    h,
    keys.join(" "),
    label,
    null,
    fromNote(
      h,
      scope,
      sourceOf(view, (layer) => layerRule(layer, keys) !== null),
    ),
    Dropdown(h, {
      key: `rule-${keys.join(" ")}`,
      props: {
        label: `${label}: rule`,
        options: [
          { value: "", label: below === null ? "Default" : `Default (${ruleText[below]})` },
          // Two web rules that differ, from before they were one row.
          ...(own === "mixed" ? [{ value: "mixed", label: "Mixed", disabled: true }] : []),
          ...ToolRule.literals.map((rule) => ({ value: rule, label: ruleLabel[rule] })),
        ],
        value: own ?? "",
        look: "controls-rule",
      },
      onEmit: { Picked: ({ value }) => EditorMessage.PickedRule({ keys, rule: value }) },
    }),
  );
};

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
      ToggledSkills: ($, { on }) => $.run(save($.props, { skills: on })),
      ToggledGoOn: ($, { on }) => $.run(save($.props, { goOn: on })),
      ToggledSkill: ($, { name, on }) => $.run(save($.props, { skill: { [name]: on } })),
      ToggledServer: ($, { name, on }) => $.run(save($.props, { servers: { [name]: on } })),
      PickedRule: ($, { keys, rule }) => {
        const decoded = Option.getOrNull(Schema.decodeUnknownOption(ToolRule)(rule));

        return $.run(save($.props, rulePatch(keys, decoded)));
      },
      ExpandedServer: ($, { name }) => $.evolve({ open: (open) => (open === name ? null : name) }),
      ClearedLayer: ($, { servers, rules, skill }) => {
        const patch: ControlsPatch = {
          webSearch: null,
          goOn: null,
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
          const skillsSource = sourceOf(view, (layer) => layer.skills !== undefined);
          const active = props.servers.filter((server) => server.status !== "pending");

          return h.div.class("controls", props.compact && "compact").children(
            h.div.class("controls-section").children(
              h.div
                .class("controls-section-head")
                .children(h.span.class("controls-section-title").children("Capabilities")),
              row(
                h,
                "go-on",
                "Go on after a usage limit",
                props.compact
                  ? null
                  : "Work that a limit stopped goes on by itself when it resets.",
                fromNote(
                  h,
                  scope,
                  sourceOf(view, (layer) => layer.goOn !== undefined),
                ),
                switchButton(
                  h,
                  "Go on after a usage limit",
                  effective.goOn,
                  EditorMessage.ToggledGoOn({ on: !effective.goOn }),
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
                                const keys = [mcpToolKey(server.name, tool)];

                                return ruleRow(h, view, scope, { label: tool, keys });
                              }),
                            )
                          : null,
                      );
                  }),
                ),

            h.div
              .class("controls-section")
              .children(
                h.div
                  .class("controls-section-head")
                  .children(h.span.class("controls-section-title").children("Built-in tools")),
                ...ruleGroups.flatMap((group) =>
                  group.rows.map((item) => ruleRow(h, view, scope, item)),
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

/** Tools whose calls auto mode checks when they have no rule. The others only read. */
const isGuarded = (keys: ReadonlyArray<string>) =>
  keys.some((key) => key === "bash" || key === "edit");

/** "auto" is a tool with no rule. */
const Choice = Schema.Literals(["auto", ...ToolRule.literals]);

type Choice = typeof Choice.Type;

const choiceLabel: Readonly<Record<Choice, string>> = { auto: "Auto", ...ruleLabel };

/** The rule of a row, or null when its keys have different ones. */
const ruleOf = (own: Controls, keys: ReadonlyArray<string>): Choice | null => {
  const rule = layerRule(own, keys) ?? (isGuarded(keys) ? "auto" : "allow");

  return rule === "mixed" ? null : rule;
};

const RulesMessage = UiSchema.TaggedEnum({
  PickedRule: { keys: Schema.Array(Schema.String), rule: Choice },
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
        // What a tool does with no rule: a check of each call, or a plain yes.
        const none = isGuarded(keys) ? "auto" : "allow";
        const saved = rule === none || rule === "auto" ? null : rule;

        return $.run(saveGeneral(rulePatch(keys, saved), RulesMessage.Saved));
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
                      (isGuarded(item.keys) ? Choice : ToolRule).literals.map(
                        (rule) => [rule, choiceLabel[rule]] as const,
                      ),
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
                    "Auto runs normal work and asks you about a call that could do harm you did not ask for. Agents always ask before they merge a change or edit a project's settings.",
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
            Dropdown(h, {
              key: "effort",
              props: {
                label: "How long agents think",
                options: [
                  { value: "", label: "Auto" },
                  ...Effort.literals.map((level) => ({
                    value: level,
                    label: EFFORT_LABELS[level],
                  })),
                ],
                value: effort ?? "",
                look: "st-select",
              },
              onEmit: { Picked: ({ value }) => ThinkingMessage.PickedEffort({ effort: value }) },
            }),
          ),
          notSaved(h, model.failed),
        ),
      );
    },
  })
  .pipe(Component.provide([GetControls.layer, SetControls.layer]));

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

const Decision = Schema.Literals(["once", "always", "deny"]);

type Decision = typeof Decision.Type;

const ApprovalMessage = UiSchema.TaggedEnum({
  Picked: { index: Schema.Number },
  /** A no, with what the agent should do in place of the call. */
  SentOwn: {},
  ChangedOwn: { text: Schema.String },
  Sent: { ok: Schema.Boolean },
});

/** The plan in a question from before plan mode was removed. It may be in a file instead. */
const PlanInput = Schema.fromJsonString(Schema.Struct({ plan: Schema.String }));

const planOf = (input: string) =>
  Option.match(Schema.decodeUnknownOption(PlanInput)(input), {
    onNone: () => "The plan is in the messages above.",
    onSome: ({ plan }) => plan,
  });

const Ended = Schema.Literals(["once", "always", "deny", "withdrawn"]);

const decisionText: Record<typeof Ended.Type, string> = {
  once: "Allowed once",
  always: "Allowed in this chat",
  deny: "Denied",
  withdrawn: "No longer needed",
};

const JsonInput = Schema.fromJsonString(Schema.Json);

/** The exact input, all of it, as a person reads it. */
const inputText = (input: string) =>
  Option.match(Schema.decodeUnknownOption(JsonInput)(input), {
    onSome: readable,
    onNone: () => input,
  });

const GrantInput = Schema.fromJsonString(GrantRequest);

/** What a yes to a time-limited grant means, with the end in the reader's own time. */
const grantFacts = (tool: string, input: string): ReadonlyArray<AskFact> =>
  tool === `mcp__project__${GRANT_TOOL}`
    ? Option.match(Schema.decodeUnknownOption(GrantInput)(input), {
        onNone: () => [],
        onSome: ({ until, allPaths }) =>
          [
            `Until ${clockOf(Date.parse(until), Date.now())}, finished changes in this project merge without a question to you when their checks pass.`,
            allPaths
              ? "This includes the files that always ask, such as migrations and sign-in code."
              : "Files that always ask, such as migrations and sign-in code, still ask.",
          ].map((text) => ({ label: null, text, tone: "plain" as const })),
      })
    : [];

const says = (label: string): AskChoice => ({ label, says: "" });

/** The words for a question from a server that did not write them. */
const plainCard = (tool: string, stopped: boolean): AskCard => {
  const label =
    ALWAYS_ASKED_LABELS.get(tool) ??
    Object.entries(TOOL_KEYS).find(([key]) => key === tool)?.[1] ??
    tool;

  const plan = tool === PLAN_KEY;

  return {
    question: plan ? "Start this plan?" : `Allow: ${label}?`,
    link: null,
    facts: [],
    code: null,
    covered: plan,
    once: says(plan ? "Start it" : "Allow once"),
    always:
      plan || ALWAYS_ASKED.includes(tool)
        ? null
        : says(stopped ? "Allow calls like this" : "Allow in this chat"),
    deny: says(plan ? "Change the plan" : "Deny"),
  };
};

const answersOf = (card: AskCard) => {
  const { always, deny, once } = card;

  const all: ReadonlyArray<readonly [Decision, AskChoice | null]> = [
    ["once", once],
    ["always", always],
    ["deny", deny],
  ];

  return all.flatMap(([decision, choice]) => (choice === null ? [] : [{ decision, choice }]));
};

const cardFor = (props: {
  readonly card: AskCard | null;
  readonly reason: string | null;
  readonly tool: string;
}) => props.card ?? plainCard(props.tool, props.reason !== null);

const send = (
  props: { readonly threadId: string; readonly approvalId: string },
  decision: Decision,
  reason?: string,
) =>
  AnswerApproval.make({
    threadId: ThreadId.make(props.threadId),
    approvalId: props.approvalId,
    decision,
    reason,
  }).pipe(
    Command.match({
      onSuccess: () => ApprovalMessage.Sent({ ok: true }),
      onFailure: () => ApprovalMessage.Sent({ ok: false }),
    }),
  );

/** An agent asked to run a tool: the person picks an answer, or writes what to do instead. */
export const ApprovalCard = Html.component({
  name: "ApprovalCard",
  props: Schema.Struct({
    threadId: Schema.String,
    approvalId: Schema.String,
    tool: Schema.String,
    input: Schema.String,
    /** Why auto mode stopped the call; null when a rule asks. */
    reason: Schema.NullOr(Schema.String),
    card: Schema.NullOr(AskCard),
    done: Schema.NullOr(Ended),
    /** For a withdrawn one: how it was settled in another place. */
    over: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    sent: Schema.NullOr(Decision),
    failed: Schema.Boolean,
    own: Schema.String,
  }),
  message: ApprovalMessage,
})
  .make({
    init: () => ({ sent: null, failed: false, own: "" }),
    update: {
      ChangedOwn: ($, { text }) => $.evolve({ own: text }),
      SentOwn: ($) =>
        $.evolve({ sent: "deny", failed: false }).run(send($.props, "deny", $.model.own)),
      Picked: ($, { index }) => {
        const answer = answersOf(cardFor($.props))[index];

        return answer === undefined
          ? $.model
          : $.evolve({ sent: answer.decision, failed: false }).run(send($.props, answer.decision));
      },
      Sent: ($, { ok }) => (ok ? $.model : $.evolve({ sent: null, failed: true })),
    },
    view: (h, model) => {
      const props = h.props;
      const done = props.done ?? model.sent;
      const plan = props.tool === PLAN_KEY;
      const card = cardFor(props);
      const answers = answersOf(card);
      const head = h.p.class("ask-question").children(card.question);

      if (done !== null)
        return h.div.class("ask closed").children(
          head,
          card.code === null ? null : h.code.class("ask-ran").children(card.code),
          // The answer of a card with words of its own is the message under it.
          props.card === null || done === "withdrawn"
            ? h.p.class("ask-ended").children(props.over ?? decisionText[done])
            : null,
        );

      return h.div
        .class("ask")
        .attr("role", "group")
        .attr("aria-label", card.question)
        .attr("tabindex", "-1")
        .onMount(FocusQuestion())
        .on(
          "keydown",
          ({ key }) => {
            const index = pickedBy(key, answers.length);

            return index === null ? undefined : ApprovalMessage.Picked({ index });
          },
          { preventDefault: true },
        )
        .children(
          head,
          props.reason === null
            ? null
            : h.p
                .class("ask-stopped")
                .children(
                  icon(h, "failed", 15, 2),
                  h.span.children(
                    h.span.class("ask-stopped-by").children("Auto mode stopped this. "),
                    props.reason,
                  ),
                ),
          plan
            ? Markdown.view(
                h,
                MarkdownParser.parseMarkdownLenient(planOf(props.input), { islands: {} }).document,
              ).class("prose approval-plan")
            : null,
          factRows(h, [...card.facts, ...grantFacts(props.tool, props.input)]),
          card.code === null ? null : h.pre.class("approval-input").children(card.code),
          card.link === null
            ? null
            : h.a
                .class("ask-link")
                .attr("href", card.link.url)
                .attr("target", "_blank")
                .attr("rel", "noreferrer")
                .children(card.link.label, icon(h, "external", 13)),
          // A command shows already, with all that the call sets.
          plan || (card.code !== null && card.covered)
            ? null
            : h.details
                .class("ask-input")
                .attr("open", card.covered ? undefined : "")
                .children(
                  h.summary.children("Exact input"),
                  h.pre.class("approval-input").children(inputText(props.input)),
                ),
          choiceRows(
            h,
            answers.map(({ choice }) => choice),
            (index) => ApprovalMessage.Picked({ index }),
            {
              hint: plan ? "Say what to change" : "No, do this instead",
              text: model.own,
              changed: (text) => ApprovalMessage.ChangedOwn({ text }),
              send: ApprovalMessage.SentOwn(),
            },
          ),
          model.failed
            ? h.p
                .class("ask-error bad")
                .attr("role", "alert")
                .children("Could not send the answer. Try again.")
            : null,
        );
    },
  })
  .pipe(Component.provide([AnswerApproval.layer]));
