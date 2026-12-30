import {
  type Customization,
  GENERAL_SCOPE,
  type ProjectCustomization,
} from "@farstep/contract/Customization";
import {
  type ControlsPatch,
  type ControlsView,
  type EffectiveControls,
  resolveControls,
} from "@farstep/contract/Controls";
import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ReadSettings, SaveSettings, type SettingsResult } from "../client/Customize.ts";
import { UploadFiles } from "../client/Files.ts";
import { forgetForm, keepForm, readForm } from "../client/Forms.ts";
import { UploadSkillZip } from "../client/SkillZip.ts";
import {
  DeleteFile,
  GetControls,
  ListCustomizations,
  SetControls,
  WriteTextFile,
} from "../client/Rpc.ts";
import { settingsRow, toggle } from "../ui/Settings.ts";

const Field = Schema.Literals(["name", "description", "body", "plugin", "source", "settings"]);

const Message = UiSchema.TaggedEnum({
  ClickedNewSkill: {},
  ClickedAddPlugin: {},
  ClickedEditSettings: {},
  ClosedForm: {},
  ChangedField: { field: Field, value: Schema.String },
  SubmittedSkill: {},
  ChoseSkillFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ChoseSkillZip: { files: Schema.Array(Schema.instanceOf(File)) },
  SubmittedPlugin: {},
  ClickedRemovePlugin: { id: Schema.String },
  SubmittedSettings: {},
  GotSettings: { ok: Schema.Boolean, text: Schema.String, error: Schema.NullOr(Schema.String) },
  ClickedDelete: { path: Schema.String },
  ToggledSkills: { on: Schema.Boolean },
  SavedSwitch: { ok: Schema.Boolean },
  ToggledSkill: { name: Schema.String, on: Schema.Boolean },
  /** `form`: the form whose text is saved now. */
  Finished: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    form: Schema.optional(Schema.String),
  },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Draft = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  body: Schema.String,
  plugin: Schema.String,
  source: Schema.String,
  settings: Schema.String,
});

const emptyDraft: typeof Draft.Type = {
  name: "",
  description: "",
  body: "",
  plugin: "",
  source: "",
  settings: "",
};

const Editor = Schema.Literals(["none", "skill", "plugin", "settings"]);

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Editor = typeof Editor.Type;

/** Where the text of a form stays while it is not saved. */
const formOf = (projectId: string, editor: Editor) => `skills.${projectId}.${editor}`;

const typedIn = (projectId: string, editor: Editor) =>
  readForm(formOf(projectId, editor), Draft) ?? emptyDraft;

const done = ({ ok, error }: Pick<SettingsResult, "ok" | "error">, form?: string) =>
  Message.Finished({ ok, error, form });

/** The folder that holds a skill, or the file itself for agents and commands. */
const deletePath = (item: Customization) =>
  item.kind === "skill" ? item.path.replace(/\/SKILL\.md$/, "") : item.path;

const TILE = { skill: "SK", agent: "AG", command: "/" } as const;

const KIND_TITLE = { skill: "Skills", agent: "Subagents", command: "Slash commands" } as const;

const KIND_EMPTY = {
  skill:
    "No skills yet. A skill is a folder with a SKILL.md: instructions and files for one kind of task.",
  agent:
    "No subagents. A subagent is a Markdown file in .claude/agents with its own prompt and tools.",
  command:
    "No slash commands. A command is a Markdown prompt in .claude/commands that you run with /name.",
} as const;

type Switches = Pick<EffectiveControls, "skill">;

/** `switches`: the layer of controls that turns skills on and off; null for what has no switch. */
const itemRow = (h: H, item: Customization, confirm: string | null, switches: Switches | null) => {
  const on = switches?.skill?.[item.name] ?? true;
  const path = deletePath(item);
  const confirming = confirm === path;

  return h.div
    .key(item.path)
    .class("mcp-row")
    .children(
      h.span.class("mono-tile").attr("aria-hidden", "true").children(TILE[item.kind]),
      h.div
        .class("mcp-name")
        .children(
          h.div
            .class("mcp-title")
            .children(
              item.kind === "agent" ? item.name : `/${item.name}`,
              item.argumentHint === null
                ? null
                : h.span.class("muted").children(` ${item.argumentHint}`),
            ),
          h.div.class("mcp-url").children(item.description || "No description"),
        ),
      h.span
        .class("mcp-status")
        .children(
          item.kind === "skill" ? (item.modelInvocable ? "Auto and /name" : "Only /name") : "",
        ),
      h.div.class("button-row").children(
        h.button
          .class("button button-quiet", confirming && "danger")
          .on("click", Message.ClickedDelete({ path }))
          .children(confirming ? "Delete for good" : "Delete"),
        switches === null
          ? null
          : toggle(h, item.name, on, Message.ToggledSkill({ name: item.name, on: !on })),
      ),
    );
};

const section = (
  h: H,
  kind: Customization["kind"],
  items: ReadonlyArray<Customization>,
  confirm: string | null,
  switches: Switches | null,
  action: View.Input<Msg>,
) =>
  h.div
    .class("setting")
    .children(
      h.div
        .class("setting-head")
        .children(h.h2.class("setting-title").children(KIND_TITLE[kind]), action),
      items.length === 0
        ? h.p.class("setting-sub").children(KIND_EMPTY[kind])
        : h.div
            .class("mcp-list")
            .children(items.map((item) => itemRow(h, item, confirm, switches))),
    );

const skillForm = (h: H, draft: typeof Draft.Type, notice: string | null) =>
  h.form
    .class("mcp-form")
    .on("submit", Message.SubmittedSkill(), { preventDefault: true })
    .children(
      h.div.class("field-pair").children(
        h.label.class("field").children(
          h.span.class("field-label").children("Name"),
          h.input
            .class("mono")
            .attr("placeholder", "review-pr")
            .value(draft.name)
            .on("input", ({ value }) => Message.ChangedField({ field: "name", value })),
        ),
        h.label.class("field").children(
          h.span.class("field-label").children("When to use it"),
          h.input
            .attr("placeholder", "Review a pull request for bugs and style.")
            .value(draft.description)
            .on("input", ({ value }) => Message.ChangedField({ field: "description", value })),
        ),
      ),
      h.label.class("field").children(
        h.span.class("field-label").children("Instructions"),
        h.textarea
          .class("ctx-textarea")
          .attr("rows", "8")
          .value(draft.body)
          .on("input", ({ value }) => Message.ChangedField({ field: "body", value })),
        h.span
          .class("field-hint")
          .children(
            "Or upload a skill's files (SKILL.md and the files it uses) into a folder with this name.",
          ),
      ),
      h.div.class("button-row end").children(
        notice === null ? null : h.span.class("save-notice").children(notice),
        h.label.class("button").children(
          "Upload files",
          h.input
            .attr("type", "file")
            .attr("multiple", "multiple")
            .class("ctx-file-input")
            .value("")
            .on("change", ({ files }) => Message.ChoseSkillFiles({ files })),
        ),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.ClosedForm())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(h.isRunning(WriteTextFile))
          .children("Save skill"),
      ),
    );

const pluginForm = (h: H, draft: typeof Draft.Type, notice: string | null) =>
  h.form
    .class("mcp-form")
    .on("submit", Message.SubmittedPlugin(), { preventDefault: true })
    .children(
      h.div.class("field-pair").children(
        h.label.class("field").children(
          h.span.class("field-label").children("Plugin"),
          h.input
            .class("mono")
            .attr("placeholder", "name@marketplace")
            .value(draft.plugin)
            .on("input", ({ value }) => Message.ChangedField({ field: "plugin", value })),
        ),
        h.label.class("field").children(
          h.span.class("field-label").children("Marketplace source"),
          h.input
            .class("mono")
            .attr("placeholder", "owner/repo or a git URL")
            .value(draft.source)
            .on("input", ({ value }) => Message.ChangedField({ field: "source", value })),
        ),
      ),
      h.span
        .class("field-hint")
        .children(
          "Claude threads install it before their first turn. Leave the source empty for a marketplace that is already listed.",
        ),
      h.div
        .class("button-row end")
        .children(
          notice === null ? null : h.span.class("save-notice").children(notice),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", Message.ClosedForm())
            .children("Cancel"),
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(h.isRunning(SaveSettings))
            .children("Add plugin"),
        ),
    );

const settingsForm = (h: H, draft: typeof Draft.Type, notice: string | null) =>
  h.form
    .class("mcp-form")
    .on("submit", Message.SubmittedSettings(), { preventDefault: true })
    .children(
      h.label.class("field").children(
        h.span.class("field-label").children(".claude/settings.json"),
        h.textarea
          .class("ctx-textarea mono")
          .attr("rows", "14")
          .attr("spellcheck", "false")
          .value(draft.settings)
          .on("input", ({ value }) => Message.ChangedField({ field: "settings", value })),
        h.span
          .class("field-hint")
          .children(
            "Claude Code settings for every thread: hooks, permissions, env, enabledPlugins and extraKnownMarketplaces.",
          ),
      ),
      h.div
        .class("button-row end")
        .children(
          notice === null ? null : h.span.class("save-notice").children(notice),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", Message.ClosedForm())
            .children("Cancel"),
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(h.isRunning(SaveSettings))
            .children("Save settings"),
        ),
    );

const scopeOf = (projectId: string) =>
  projectId === GENERAL_SCOPE ? null : ProjectId.make(projectId);

/** Null takes the layer's own answer away: on, unless a layer below says otherwise. */
const saveControls = (projectId: string, patch: ControlsPatch) =>
  SetControls.make({
    scope: projectId === GENERAL_SCOPE ? "general" : "project",
    projectId: scopeOf(projectId),
    threadId: null,
    patch,
  }).pipe(
    Command.match({
      onSuccess: () => Message.SavedSwitch({ ok: true }),
      onFailure: () => Message.SavedSwitch({ ok: false }),
    }),
  );

const EMPTY: ProjectCustomization = {
  items: [],
  settings: { marketplaces: [], plugins: [], hooks: [], error: null },
  version: "",
};

export const SkillsPage = Html.component({
  name: "SkillsPage",
  props: Schema.Struct({
    projectId: Schema.String,
    /** Skills, subagents and commands; or plugins, hooks and settings.json. */
    part: Schema.Literals(["skills", "plugins"]),
  }),
  model: Schema.Struct({
    editor: Editor,
    draft: Draft,
    notice: Schema.NullOr(Schema.String),
    confirm: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    custom: {
      query: ListCustomizations,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    controls: {
      query: GetControls,
      args: ({ props }) => ({ projectId: scopeOf(props.projectId), threadId: null }),
    },
  },
})
  .make({
    init: () => ({ editor: "none" as const, draft: emptyDraft, notice: null, confirm: null }),
    update: {
      ClickedNewSkill: ($) =>
        $.evolve({
          editor: "skill",
          draft: typedIn($.props.projectId, "skill"),
          notice: null,
        }),
      ClickedAddPlugin: ($) =>
        $.evolve({
          editor: "plugin",
          draft: typedIn($.props.projectId, "plugin"),
          notice: null,
        }),
      ClickedEditSettings: ($) =>
        $.evolve({ notice: null }).run(
          ReadSettings.make({ projectId: $.props.projectId }).pipe(
            Command.map((result) => Message.GotSettings(result)),
          ),
        ),
      GotSettings: ($, { ok, text, error }) =>
        ok
          ? $.evolve({
              editor: "settings",
              draft: readForm(formOf($.props.projectId, "settings"), Draft) ?? {
                ...emptyDraft,
                settings: text,
              },
            })
          : $.evolve({ notice: error }),
      ClosedForm: ($) =>
        $.evolve({ editor: "none", notice: null }).run(
          forgetForm(formOf($.props.projectId, $.model.editor)),
        ),
      ChangedField: ($, { field, value }) => {
        const draft = { ...$.model.draft, [field]: value };

        return $.evolve({ draft }).run(
          keepForm(formOf($.props.projectId, $.model.editor), Draft, draft),
        );
      },
      SubmittedSkill: ($) => {
        const { name, description, body } = $.model.draft;

        if (!SKILL_NAME.test(name.trim()))
          return $.evolve({ notice: "Use a short lowercase name with hyphens." });

        if (description.trim() === "" || body.trim() === "")
          return $.evolve({ notice: "Say when to use it and write the instructions." });

        const content = `---\nname: ${name.trim()}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.trim()}\n`;

        return $.evolve({ notice: null }).run(
          WriteTextFile.make({
            projectId: ProjectId.make($.props.projectId),
            path: `.claude/skills/${name.trim()}/SKILL.md`,
            content,
          }).pipe(
            Command.match({
              onSuccess: () =>
                Message.Finished({
                  ok: true,
                  error: null,
                  form: formOf($.props.projectId, "skill"),
                }),
              onFailure: (error) =>
                Message.Finished({
                  ok: false,
                  error: error instanceof Invalid ? error.message : "The skill was not saved.",
                }),
            }),
          ),
        );
      },
      ChoseSkillFiles: ($, { files }) => {
        const name = $.model.draft.name.trim();

        if (files.length === 0) return $.model;

        if (!SKILL_NAME.test(name))
          return $.evolve({
            notice: "Name the skill first: its files go in a folder with that name.",
          });

        return $.evolve({ notice: null }).run(
          UploadFiles.make({
            projectId: $.props.projectId,
            folder: `.claude/skills/${name}`,
            files,
            pin: false,
          }).pipe(Command.map((result) => done(result, formOf($.props.projectId, "skill")))),
        );
      },
      ChoseSkillZip: ($, { files }) => {
        const file = files[0];

        if (file === undefined) return $.model;

        return $.evolve({ notice: null, confirm: null }).run(
          UploadSkillZip.make({ projectId: $.props.projectId, file }).pipe(
            Command.map(({ ok, error }) => Message.Finished({ ok, error })),
          ),
        );
      },
      SubmittedPlugin: ($) => {
        const id = $.model.draft.plugin.trim();

        if (!/^[\w.-]+@[\w.-]+$/.test(id))
          return $.evolve({ notice: "Write the plugin as name@marketplace." });

        return $.evolve({ notice: null }).run(
          SaveSettings.make({
            projectId: $.props.projectId,
            text: null,
            plugin: { id, source: $.model.draft.source.trim(), remove: false },
          }).pipe(Command.map((result) => done(result, formOf($.props.projectId, "plugin")))),
        );
      },
      ClickedRemovePlugin: ($, { id }) =>
        $.run(
          SaveSettings.make({
            projectId: $.props.projectId,
            text: null,
            plugin: { id, source: "", remove: true },
          }).pipe(Command.map((result) => done(result))),
        ),
      SubmittedSettings: ($) =>
        $.evolve({ notice: null }).run(
          SaveSettings.make({
            projectId: $.props.projectId,
            text: $.model.draft.settings,
            plugin: null,
          }).pipe(Command.map((result) => done(result, formOf($.props.projectId, "settings")))),
        ),
      ClickedDelete: ($, { path }) =>
        $.model.confirm !== path
          ? $.evolve({ confirm: path })
          : $.evolve({ confirm: null }).run(
              DeleteFile.make({ projectId: ProjectId.make($.props.projectId), path }).pipe(
                Command.match({
                  onSuccess: () => Message.Finished({ ok: true, error: null }),
                  onFailure: () => Message.Finished({ ok: false, error: "Could not delete it." }),
                }),
              ),
            ),
      ToggledSkills: ($, { on }) =>
        $.run(
          saveControls($.props.projectId, {
            skills: $.props.projectId === GENERAL_SCOPE && on ? null : on,
          }),
        ),
      ToggledSkill: ($, { name, on }) =>
        $.run(
          saveControls($.props.projectId, {
            skill: { [name]: $.props.projectId === GENERAL_SCOPE && on ? null : on },
          }),
        ),
      SavedSwitch: ($, { ok }) => $.evolve({ notice: ok ? null : "Could not save. Try again." }),
      Finished: ($, { ok, error, form }) => {
        if (!ok) return $.evolve({ notice: error });

        const next = $.evolve({ editor: "none", draft: emptyDraft, notice: null });

        return form === undefined ? next : next.run(forgetForm(form));
      },
    },
    view: (h, model) => {
      if (AsyncResult.isInitial(h.queries.custom) || AsyncResult.isInitial(h.queries.controls))
        return h.div.class("plug-part").children(h.p.class("setting-sub").children("Loading"));

      const custom = AsyncResult.match(h.queries.custom, {
        onInitial: () => EMPTY,
        onFailure: () => EMPTY,
        onSuccess: ({ value }) => value,
      });

      const ofKind = (kind: Customization["kind"]) =>
        custom.items.filter((item) => item.kind === kind);

      const { settings } = custom;

      const general = h.props.projectId === GENERAL_SCOPE;

      const controls = AsyncResult.getOrElse(h.queries.controls, (): ControlsView | null => null);

      // A project shows what holds there: its own answer, or the general one.
      const own = general
        ? resolveControls(controls?.general ?? null)
        : resolveControls(controls?.general ?? null, controls?.project ?? null);

      const skills = h.props.part === "skills";
      const allOn = own.skills ?? true;

      return h.div.class("plug-part").children(
        h.p
          .class("setting-sub")
          .children(
            general
              ? "For every project and chat. A project's own skill with the same name wins."
              : "Only for this project. They live in its .claude folder, and agents can change them too: see Changes by agents.",
          ),
        model.editor === "none" && model.notice !== null
          ? h.p.class("mcp-error bad").attr("role", "alert").children(model.notice)
          : null,
        skills
          ? h.div
              .class("st-section plug-switch")
              .children(
                settingsRow(
                  h,
                  { label: "Use skills", sub: "Agents load a skill when a task fits it." },
                  toggle(h, "Use skills", allOn, Message.ToggledSkills({ on: !allOn })),
                ),
              )
          : null,
        skills && model.editor === "skill" ? skillForm(h, model.draft, model.notice) : null,
        !skills
          ? null
          : section(
              h,
              "skill",
              ofKind("skill"),
              model.confirm,
              allOn ? own : null,
              model.editor === "skill"
                ? null
                : h.div.class("button-row").children(
                    h.label
                      .class("button", h.isRunning(UploadSkillZip) && "disabled")
                      .attr("title", "A .zip with a SKILL.md, as Claude exports skills")
                      .children(
                        h.isRunning(UploadSkillZip) ? "Uploading…" : "Upload .zip",
                        h.input
                          .attr("type", "file")
                          .attr("accept", ".zip,application/zip")
                          .class("ctx-file-input")
                          .disabled(h.isRunning(UploadSkillZip))
                          .value("")
                          .on("change", ({ files }) => Message.ChoseSkillZip({ files })),
                      ),
                    h.button
                      .class("button button-primary")
                      .on("click", Message.ClickedNewSkill())
                      .children("New skill"),
                  ),
            ),
        skills
          ? null
          : h.div.class("setting").children(
              h.div
                .class("setting-head")
                .children(
                  h.h2.class("setting-title").children("Plugins"),
                  model.editor === "plugin"
                    ? null
                    : h.button
                        .class("button")
                        .on("click", Message.ClickedAddPlugin())
                        .children("Add plugin"),
                ),
              model.editor === "plugin" ? pluginForm(h, model.draft, model.notice) : null,
              settings.plugins.length === 0
                ? h.p
                    .class("setting-sub")
                    .children(
                      "No plugins. A plugin bundles skills, agents, hooks and MCP servers, installed from a marketplace repository.",
                    )
                : h.div.class("mcp-list").children(
                    settings.plugins.map((id) =>
                      h.div
                        .key(id)
                        .class("mcp-row")
                        .children(
                          h.span.class("mono-tile").attr("aria-hidden", "true").children("PL"),
                          h.div
                            .class("mcp-name")
                            .children(
                              h.div.class("mcp-title mono").children(id),
                              h.div.class("mcp-url").children("Claude threads only"),
                            ),
                          h.span.class("mcp-status").children(""),
                          h.div
                            .class("button-row")
                            .children(
                              h.button
                                .class("button button-quiet")
                                .disabled(h.isRunning(SaveSettings))
                                .on("click", Message.ClickedRemovePlugin({ id }))
                                .children("Remove"),
                            ),
                        ),
                    ),
                  ),
              settings.marketplaces.length === 0
                ? null
                : h.p
                    .class("setting-sub")
                    .children(`Marketplaces: ${settings.marketplaces.join(", ")}`),
            ),
        skills ? section(h, "agent", ofKind("agent"), model.confirm, null, null) : null,
        skills ? section(h, "command", ofKind("command"), model.confirm, null, null) : null,
        skills
          ? null
          : h.div
              .class("setting")
              .children(
                h.div
                  .class("setting-head")
                  .children(
                    h.h2.class("setting-title").children("Hooks and settings"),
                    model.editor === "settings"
                      ? null
                      : h.button
                          .class("button")
                          .disabled(h.isRunning(ReadSettings))
                          .on("click", Message.ClickedEditSettings())
                          .children("Edit settings.json"),
                  ),
                model.editor === "settings" ? settingsForm(h, model.draft, model.notice) : null,
                h.p
                  .class("setting-sub", settings.error !== null && "bad")
                  .children(
                    settings.error ??
                      (settings.hooks.length === 0
                        ? "No hooks. Hooks run shell commands on events such as PreToolUse or Stop."
                        : `Hooks on ${settings.hooks.join(", ")}. Every worker thread runs them; API-key threads run PreToolUse, PostToolUse, UserPromptSubmit, Stop and SessionStart.`),
                  ),
              ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListCustomizations.layer,
      GetControls.layer,
      SetControls.layer,
      WriteTextFile.layer,
      DeleteFile.layer,
      UploadFiles.layer,
      UploadSkillZip.layer,
      ReadSettings.layer,
      SaveSettings.layer,
    ]),
  );
