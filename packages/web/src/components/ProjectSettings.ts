import { COMMON_EFFORTS, Effort, EFFORT_LABELS, levelOf } from "@farstep/contract/Controls";
import {
  Credential,
  EMPTY_MODEL_SETTINGS,
  ModelChoice,
  ModelEfforts,
  ModelSettings,
} from "@farstep/contract/Credential";
import { Invalid } from "@farstep/contract/Errors";
import { CredentialId, ProjectId } from "@farstep/contract/Ids";
import {
  hasGitHubComments,
  hasMessages,
  hueOf,
  iconOf,
  isCodeRepoName,
  modelOf,
  Project,
  ProjectHue,
  ProjectIcon,
  Repository,
  RepositoryHost,
  isOnGitHub,
  repositoryHost,
  serverOf,
  threadLimitText,
} from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Change, forgetForm, keepForm, onTopOf, readForm, stillHolds } from "../client/Forms.ts";
import { isLoading } from "../client/Loading.ts";
import {
  CreateCodeRepo,
  GetCodeRepoAccess,
  GetControls,
  GetModelSettings,
  GetProject,
  ListCredentials,
  ListModelEfforts,
  ListTeamCredentials,
  UpdateProject,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { lookPicker } from "../ui/Look.ts";
import { settingsRow, toggle } from "../ui/Settings.ts";
import { AppRoute } from "../routes.ts";
import { MergeSettings } from "./Merging.ts";
import { levelsFor, modelOptions, optionName } from "./ModelMenu.ts";
import { RepoPicker } from "./Repositories.ts";
import { Dropdown } from "./Dropdown.ts";
import { InForce } from "./InForce.ts";
import { loadFailed, PROJECT_GONE, lastGood } from "./LoadFailed.ts";
import { LayerFocus } from "./LayerFocus.ts";

/**
 * What was changed here and is not saved. A field that is left out shows what the project has: the
 * project chat can change it too, and a Save must not undo that.
 */
const Edits = Schema.Struct({
  name: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  repos: Schema.optional(Change(Schema.Array(Repository))),
  /** For the threads and for the project chat. */
  model: Schema.optional(ModelChoice),
  effort: Schema.optional(Effort),
  chatModel: Schema.optional(ModelChoice),
});

type Edits = typeof Edits.Type;

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  /** The icon and color, beside the name. A pick is saved at once. */
  ToggledLook: {},
  PickedIcon: { icon: ProjectIcon },
  PickedHue: { hue: ProjectHue },
  /** The icon shows it; "Saved" would seem to cover the rest of the draft. */
  SavedLook: {},
  /** Saved at once, like the icon. */
  ToggledMessages: { on: Schema.Boolean },
  ToggledGitHubComments: { on: Schema.Boolean },
  ChangedInstructions: { value: Schema.String },
  ClickedAddRepo: {},
  ChangedRepoDraft: { value: Schema.String },
  PickedRepoHost: { host: RepositoryHost },
  ChangedRepoImport: { value: Schema.String },
  CreatedRepo: { repos: Schema.Array(Repository) },
  FailedRepo: { error: Schema.String },
  ClickedClone: { name: Schema.String },
  GotClone: { name: Schema.String, command: Schema.String },
  ClickedCopyClone: {},
  ClosedClone: {},
  /** Make a repository stored in Farstep. */
  SubmittedRepo: {},
  PickedRepo: { repository: Repository },
  ClosedRepo: {},
  ClickedRemoveRepo: { slug: Schema.String },
  /** `value` is "credentialId|model". */
  PickedModel: { value: Schema.String },
  PickedChatModel: { value: Schema.String },
  PickedEffort: { value: Schema.String },
  ClickedDiscard: {},
  ClickedSave: {},
  /** `edits` is what was saved; null for a switch or a look. */
  Saved: { ok: Schema.Boolean, edits: Schema.NullOr(Edits) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Draft = Schema.Struct({
  edits: Edits,
  lookOpen: Schema.Boolean,
  repoOpen: Schema.Boolean,
  repoDraft: Schema.String,
  repoHost: RepositoryHost,
  repoImport: Schema.String,
  /** The clone command the owner asked for, for one stored repository. */
  clone: Schema.NullOr(Schema.Struct({ name: Schema.String, command: Schema.String })),
  cloneCopied: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
});

type Draft = typeof Draft.Type;

const newDraft: Draft = {
  edits: {},
  lookOpen: false,
  repoOpen: false,
  repoDraft: "",
  repoHost: "github",
  repoImport: "",
  clone: null,
  cloneCopied: false,
  notice: null,
};

const formOf = (projectId: string) => `general.${projectId}`;

const keptEdits = (project: Project): Edits => {
  const { repos, ...edits } = readForm(formOf(project.id), Edits) ?? {};
  const to = stillHolds(repos, project.repositories);

  return to === undefined ? edits : { ...edits, repos: { from: project.repositories, to } };
};

/** The fields as the page shows them: what the project has, with the edits on top. */
const fieldsOf = ({ edits }: Draft, project: Project) => ({
  name: edits.name ?? project.name,
  instructions: edits.instructions ?? project.instructions,
  repos: edits.repos?.to ?? project.repositories,
  ...modelsOf(edits, project),
});

/** Whether Save has something to do. */
const isChanged = (draft: Draft, project: Project) => {
  const { name, instructions, repos, ...models } = fieldsOf(draft, project);

  return (
    name.trim() !== project.name ||
    instructions !== project.instructions ||
    !Equal.equals(repos, project.repositories) ||
    !Equal.equals(models, modelsOf({}, project))
  );
};

const CopyClone = Command.make(
  "farstep/CopyCloneCommand",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

/** A clone command that carries the token: the secret is the part before `?expires=`. */
export const cloneCommand = (remote: string, token: string) => {
  const secret = token.split("?expires=")[0] ?? token;

  return `git clone ${remote.replace(/^https:\/\//, `https://x:${secret}@`)}`;
};

/** Saves an icon or a color, and leaves the rest of the draft alone. */
const saveLook = (projectId: ProjectId, look: { icon: ProjectIcon } | { hue: ProjectHue }) =>
  UpdateProject.make({ projectId, ...look }).pipe(
    Command.match({
      onSuccess: () => Message.SavedLook(),
      onFailure: () => Message.Saved({ ok: false, edits: null }),
    }),
  );

/** Saves a switch at once, and leaves the draft alone. */
const saveSwitch = (
  projectId: ProjectId,
  change: { projectMessages: boolean } | { githubComments: boolean },
) =>
  UpdateProject.make({ projectId, ...change }).pipe(
    Command.match({
      onSuccess: () => Message.SavedLook(),
      onFailure: () => Message.Saved({ ok: false, edits: null }),
    }),
  );

/** What the project's chat and threads run on, with what was picked here on top. */
const modelsOf = (edits: Edits, project: Project) => ({
  model: edits.model ?? project.model,
  effort: edits.effort ?? project.threadEffort ?? null,
  chatModel: edits.chatModel ?? modelOf(project, "orchestrator"),
});

const done = (ok: boolean) => (ok ? "Saved" : "Could not save");

const settingHead = (
  h: H,
  title: string,
  sub: string,
  action?: { readonly label: string; readonly message: Msg },
) =>
  h.div
    .class("setting-head")
    .children(
      h.div.children(
        h.h2.class("setting-title").children(title),
        h.p.class("setting-sub").children(sub),
      ),
      action === undefined
        ? null
        : h.button.class("button").on("click", action.message).children(action.label),
    );

const choiceOf = (value: string): ModelChoice | undefined => {
  const at = value.indexOf("|");

  return at < 1
    ? undefined
    : { credentialId: CredentialId.make(value.slice(0, at)), model: value.slice(at + 1) };
};

/**
 * What to save: only what was changed here. Both models: a chat with none of its own would follow
 * that of the threads.
 */
const saveOf = (edits: Edits, project: Project) => {
  const { model, effort, chatModel } = modelsOf(edits, project);

  return {
    ...(edits.name === undefined ? undefined : { name: edits.name.trim() || "Untitled" }),
    ...(edits.instructions === undefined ? undefined : { instructions: edits.instructions }),
    ...(edits.repos === undefined
      ? undefined
      : { repositories: onTopOf(edits.repos, project.repositories) }),
    ...(edits.model === undefined && edits.chatModel === undefined
      ? undefined
      : { model, orchestratorModel: chatModel }),
    ...(edits.effort === undefined ? undefined : { threadEffort: effort }),
  };
};

/** How hard the threads think, among the levels of their model; none when it has no levels. */
const effortPick = (
  h: H,
  { effort, model }: ReturnType<typeof modelsOf>,
  {
    credentials,
    efforts,
    usualEffort,
  }: {
    readonly credentials: ReadonlyArray<Credential>;
    readonly efforts: ReadonlyArray<ModelEfforts> | null;
    readonly usualEffort: Effort | null;
  },
) => {
  if (efforts === null || model === null) return null;

  const levels = levelsFor(efforts, credentials, model);
  const level = levelOf(levels, effort ?? usualEffort);

  return level === null
    ? null
    : Dropdown(h, {
        key: "effort",
        props: {
          label: "Effort of the threads",
          options: (levels?.efforts ?? COMMON_EFFORTS).map((value) => ({
            value,
            label: EFFORT_LABELS[value],
          })),
          value: level,
          look: "model-line-effort",
        },
        onEmit: { Picked: ({ value }) => Message.PickedEffort({ value }) },
      });
};

/** A model for the chat or the threads of this project, and at the right what goes with it. */
const modelRow = (
  h: H,
  name: string,
  model: ModelChoice | null,
  {
    credentials,
    modelSettings,
  }: {
    readonly credentials: ReadonlyArray<Credential>;
    readonly modelSettings: ModelSettings;
  },
  picked: (value: string) => Msg,
  level: ReturnType<typeof effortPick> = null,
) => {
  const credential = credentials.find((item) => item.id === model?.credentialId);

  const { options, current } = modelOptions(
    modelSettings,
    credentials,
    credential === undefined ? null : model,
  );

  const warning =
    credentials.length === 0
      ? "Add a credential in Settings first."
      : credential?.status === "failed"
        ? "This credential needs a new sign-in."
        : null;

  return h.div.class("setting-line").children(
    h.span.children(name),
    h.div.class("model-line-picks").children(
      warning === null ? null : h.span.class("field-hint").children(warning),
      Dropdown(h, {
        key: `model-${name}`,
        props: {
          label: `Model: ${name}`,
          options: [
            ...(credential === undefined ? [{ value: "", label: "Choose a model" }] : []),
            ...options.map((option) => ({ value: option.value, label: optionName(option) })),
          ],
          value: current,
          disabled: credentials.length === 0,
          look: "model-line-model",
        },
        onEmit: { Picked: ({ value }) => picked(value) },
      }),
      level,
    ),
  );
};

const reposTo = (project: Project, to: ReadonlyArray<Repository>): Edits => ({
  repos: { from: project.repositories, to },
});

/** Changes the form, and keeps what is not saved in case the window closes. */
const edit = (
  $: Component.Step<Draft, Msg, never> & { readonly props: { readonly project: Project } },
  change: Edits,
) => {
  const { project } = $.props;
  const all = { ...$.model.edits, ...change };

  // A text that was put back is no change: it shows what the project has again.
  const edits: Edits = {
    ...all,
    name: all.name === project.name ? undefined : all.name,
    instructions: all.instructions === project.instructions ? undefined : all.instructions,
  };

  const draft = { ...$.model, edits, notice: null };

  return $.set(draft).run(
    isChanged(draft, project)
      ? keepForm(formOf(project.id), Edits, edits)
      : forgetForm(formOf(project.id)),
  );
};

/** The editor, keyed by project: it starts from the loaded project. */
const ProjectEditor = Html.component({
  name: "ProjectEditor",
  props: Schema.Struct({
    project: Project,
    credentials: Schema.Array(Credential),
    modelSettings: ModelSettings,
    /** The levels of each model; null until they are known. */
    efforts: Schema.NullOr(Schema.Array(ModelEfforts)),
    /** The level from Settings, for a project with none of its own. */
    usualEffort: Schema.NullOr(Effort),
  }),
  model: Draft,
  message: Message,
})
  .make({
    init: ($) => ({ ...newDraft, edits: keptEdits($.props.project) }),
    update: {
      ChangedName: ($, { value }) => edit($, { name: value }),
      ToggledLook: ($) => $.evolve({ lookOpen: (open) => !open }),
      PickedIcon: ($, { icon: name }) => $.run(saveLook($.props.project.id, { icon: name })),
      PickedHue: ($, { hue }) => $.run(saveLook($.props.project.id, { hue })),
      ToggledMessages: ($, { on }) =>
        $.evolve({ notice: null }).run(saveSwitch($.props.project.id, { projectMessages: on })),
      ToggledGitHubComments: ($, { on }) =>
        $.evolve({ notice: null }).run(saveSwitch($.props.project.id, { githubComments: on })),
      SavedLook: ($) => $.model,
      ChangedInstructions: ($, { value }) => edit($, { instructions: value }),
      ClickedAddRepo: ($) => $.evolve({ repoOpen: true, repoDraft: "", repoImport: "" }),
      ChangedRepoDraft: ($, { value }) => $.evolve({ repoDraft: value }),
      PickedRepoHost: ($, { host }) => $.evolve({ repoHost: host, notice: null }),
      ChangedRepoImport: ($, { value }) => $.evolve({ repoImport: value }),
      // A stored repository is made at once, so the draft takes the saved list.
      CreatedRepo: ($, { repos }) =>
        edit($, reposTo($.props.project, repos)).evolve({
          repoOpen: false,
          repoDraft: "",
          repoImport: "",
        }),
      FailedRepo: ($, { error }) => $.evolve({ notice: error }),
      ClickedClone: ($, { name }) =>
        $.evolve({ clone: null, cloneCopied: false }).run(
          GetCodeRepoAccess.make({ projectId: $.props.project.id, name, write: true }).pipe(
            Command.match({
              onSuccess: (access) =>
                Message.GotClone({ name, command: cloneCommand(access.remote, access.token) }),
              onFailure: () => Message.FailedRepo({ error: "Could not make a clone command." }),
            }),
          ),
        ),
      GotClone: ($, { name, command }) => $.evolve({ clone: { name, command } }),
      ClickedCopyClone: ($) =>
        $.model.clone === null
          ? $.model
          : $.evolve({ cloneCopied: true }).run(
              CopyClone.make({ text: $.model.clone.command }).pipe(Command.asNoop),
            ),
      ClosedClone: ($) => $.evolve({ clone: null, cloneCopied: false }),
      SubmittedRepo: ($) => {
        const name = $.model.repoDraft.trim().toLowerCase();

        if (!isCodeRepoName(name))
          return $.evolve({
            notice: "Use lower-case letters, digits, '.', '_' or '-' for the name.",
          });

        const importUrl = $.model.repoImport.trim();

        return $.evolve({ notice: null }).run(
          CreateCodeRepo.make(
            importUrl === ""
              ? { projectId: $.props.project.id, name }
              : { projectId: $.props.project.id, name, importUrl },
          ).pipe(
            Command.match({
              onSuccess: (project) => Message.CreatedRepo({ repos: project.repositories }),
              onFailure: (error) =>
                Message.FailedRepo({
                  error: error instanceof Invalid ? error.message : "The repository was not made.",
                }),
            }),
          ),
        );
      },
      PickedRepo: ($, { repository }) =>
        edit(
          $,
          reposTo($.props.project, [
            ...fieldsOf($.model, $.props.project).repos.filter(
              (item) => item.slug !== repository.slug,
            ),
            repository,
          ]),
        ).evolve({ repoOpen: false }),
      ClosedRepo: ($) => $.evolve({ repoOpen: false, repoDraft: "" }),
      ClickedRemoveRepo: ($, { slug }) =>
        edit(
          $,
          reposTo(
            $.props.project,
            fieldsOf($.model, $.props.project).repos.filter((item) => item.slug !== slug),
          ),
        ),
      PickedModel: ($, { value }) => edit($, { model: choiceOf(value) }),
      PickedChatModel: ($, { value }) => edit($, { chatModel: choiceOf(value) }),
      PickedEffort: ($, { value }) =>
        edit($, { effort: Option.getOrUndefined(Schema.decodeUnknownOption(Effort)(value)) }),
      ClickedDiscard: ($) => $.set(newDraft).run(forgetForm(formOf($.props.project.id))),
      ClickedSave: ($) => {
        const { edits } = $.model;

        return $.evolve({ notice: null }).run(
          UpdateProject.make({
            projectId: $.props.project.id,
            ...saveOf(edits, $.props.project),
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true, edits }),
              onFailure: () => Message.Saved({ ok: false, edits }),
            }),
          ),
        );
      },
      Saved: ($, { ok, edits }) => {
        const next = $.evolve({ notice: done(ok) });

        // What was typed while the save ran stays.
        return ok && edits !== null && Equal.equals(edits, $.model.edits)
          ? next.evolve({ edits: {} }).run(forgetForm(formOf($.props.project.id)))
          : next;
      },
    },
    view: (h, model) => {
      const saving = h.isRunning(UpdateProject);
      const creating = h.isRunning(CreateCodeRepo);
      const { name: typedName, instructions, repos, ...runsOn } = fieldsOf(model, h.props.project);
      const idle = saving || !isChanged(model, h.props.project);
      const messagesOn = h.props.project.projectMessages !== false;
      const commentsOn = h.props.project.githubComments === true;

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("General"),
              h.p
                .class("page-sub")
                .children(
                  "Say anything else in the project chat, such as “review each change for security” or “update the dependencies every Monday”.",
                ),
            ),
          h.div.class("button-row").children(
            model.notice === null ? null : h.span.class("save-notice").children(model.notice),
            h.button
              .class("button")
              .disabled(idle)
              .on("click", Message.ClickedDiscard())
              .children("Discard"),
            h.button
              .class("button button-primary")
              .disabled(idle)
              .on("click", Message.ClickedSave())
              .children(saving ? "Saving" : "Save"),
          ),
        ),

        h.div.class("field").children(
          h.span.class("setting-title").children("Name"),
          h.div.class("name-row").children(
            h.button
              .class("look-button project-icon", `hue-${hueOf(h.props.project)}`)
              .attr("type", "button")
              .attr("title", "Icon and color")
              .attr("aria-label", "Icon and color")
              .attr("aria-haspopup", "dialog")
              .attr("aria-expanded", model.lookOpen ? "true" : "false")
              .on("click", Message.ToggledLook())
              .children(icon(h, iconOf(h.props.project))),
            h.input
              .attr("aria-label", "Name")
              .value(typedName)
              .on("input", ({ value }) => Message.ChangedName({ value })),
            model.lookOpen
              ? h.button
                  .class("menu-scrim")
                  .attr("type", "button")
                  .attr("tabindex", "-1")
                  .attr("aria-label", "Close icon and color")
                  .on("click", Message.ToggledLook())
              : null,
            model.lookOpen
              ? h.div
                  .class("msg-menu look-menu")
                  .onMount(LayerFocus())
                  .attr("role", "dialog")
                  .attr("aria-label", "Icon and color")
                  .children(
                    lookPicker(h, h.props.project, {
                      hue: (hue) => Message.PickedHue({ hue }),
                      icon: (name) => Message.PickedIcon({ icon: name }),
                    }),
                  )
              : null,
          ),
        ),

        h.div.class("setting").children(
          settingHead(h, "Instructions", "Rules that every thread follows."),
          h.textarea
            .attr("rows", "5")
            .attr("aria-label", "Instructions")
            .value(instructions)
            .on("input", ({ value }) => Message.ChangedInstructions({ value })),
        ),

        h.div.class("setting").children(
          settingHead(h, "Repositories", "Each thread works on a copy of these.", {
            label: "Add repository",
            message: Message.ClickedAddRepo(),
          }),
          model.repoOpen
            ? h.div.class("repo-form").children(
                h.div
                  .class("segmented")
                  .attr("role", "radiogroup")
                  .attr("aria-label", "Where the code lives")
                  .children(
                    (["github", "farstep"] as const).map((item) =>
                      h.button
                        .key(item)
                        .class("segment", model.repoHost === item && "selected")
                        .attr("type", "button")
                        .attr("role", "radio")
                        .attr("aria-checked", model.repoHost === item ? "true" : "false")
                        .on("click", Message.PickedRepoHost({ host: item }))
                        .children(item === "github" ? "Git host" : "Store in Farstep"),
                    ),
                  ),
                model.repoHost === "github"
                  ? RepoPicker(h, {
                      key: "picker",
                      props: { taken: repos.map((repo) => repo.slug) },
                      onEmit: {
                        Picked: ({ repository }) => Message.PickedRepo({ repository }),
                        Closed: () => Message.ClosedRepo(),
                      },
                    })
                  : h.form
                      .class("repo-form")
                      .on("submit", Message.SubmittedRepo(), { preventDefault: true })
                      .children(
                        h.div.class("cred-key-row").children(
                          h.input
                            .class("mono")
                            .attr("aria-label", "Repository name")
                            .attr("placeholder", "name, such as field-notes")
                            .value(model.repoDraft)
                            .on("input", ({ value }) => Message.ChangedRepoDraft({ value })),
                          h.button
                            .class("button button-quiet")
                            .attr("type", "button")
                            .on("click", Message.ClosedRepo())
                            .children("Cancel"),
                          h.button
                            .class("button button-primary")
                            .attr("type", "submit")
                            .disabled(creating)
                            .children(
                              creating
                                ? model.repoImport.trim() === ""
                                  ? "Creating"
                                  : "Importing"
                                : "Create",
                            ),
                        ),
                        h.input
                          .class("mono")
                          .attr("aria-label", "Import from a public git URL (optional)")
                          .attr("placeholder", "Import from a public https git URL (optional)")
                          .value(model.repoImport)
                          .on("input", ({ value }) => Message.ChangedRepoImport({ value })),
                        h.p
                          .class("setting-sub")
                          .children(
                            "The code is kept in this Farstep, in Cloudflare Artifacts. Threads work on branches; you read and merge each change in its thread. It is created at once, without Save.",
                          ),
                      ),
              )
            : null,
          repos.length === 0
            ? h.p.class("setting-sub").children("No repositories yet.")
            : h.div.class("set-list").children(
                repos.map((repo) =>
                  h.div
                    .key(repo.slug)
                    .class("set-row")
                    .children(
                      h.span.class("set-row-icon").children(icon(h, "book", 16)),
                      h.span.class("set-row-name").children(repo.slug),
                      repositoryHost(repo) === "farstep"
                        ? h.span.class("repo-host").children("Farstep")
                        : isOnGitHub(repo)
                          ? null
                          : h.span.class("repo-host").children(serverOf(repo)?.address ?? ""),
                      h.span.class("set-row-meta mono").children(repo.defaultBranch),
                      (repositoryHost(repo) === "farstep" ||
                        (h.props.project.deploys === true && serverOf(repo) === null)) &&
                        h.props.project.repositories.some((saved) => saved.slug === repo.slug)
                        ? h.a
                            .class("button button-quiet button-small")
                            .attr("title", "Checks and deploys of this repository")
                            .attr(
                              "href",
                              AppRoute.Checks.href({
                                params: { projectId: h.props.project.id, repository: repo.slug },
                              }),
                            )
                            .children("Checks")
                        : null,
                      repositoryHost(repo) === "farstep" &&
                        h.props.project.repositories.some((saved) => saved.slug === repo.slug)
                        ? h.button
                            .class("button button-quiet button-small")
                            .attr("title", "A git clone command for your own machine")
                            .disabled(h.isRunning(GetCodeRepoAccess))
                            .on("click", Message.ClickedClone({ name: repo.slug }))
                            .children("Clone")
                        : null,
                      h.button
                        .class("button button-quiet button-small")
                        .on("click", Message.ClickedRemoveRepo({ slug: repo.slug }))
                        .children("Remove"),
                    ),
                ),
              ),
        ),

        model.clone === null
          ? null
          : h.div.class("setting clone-box").children(
              h.div.class("setting-head").children(
                h.div.children(
                  h.h2.class("setting-title").children(`Clone ${model.clone.name}`),
                  h.p
                    .class("setting-sub")
                    .children(
                      "Run this on your machine. The command holds a token that reads and pushes for one hour: do not share it.",
                    ),
                ),
                h.div.class("button-row").children(
                  h.button
                    .class("button")
                    .on("click", Message.ClickedCopyClone())
                    .children(model.cloneCopied ? "Copied" : "Copy"),
                  h.button
                    .class("button button-quiet")
                    .on("click", Message.ClosedClone())
                    .children("Close"),
                ),
              ),
              h.pre.class("clone-command").children(model.clone.command),
            ),

        h.div.class("setting").children(
          settingHead(
            h,
            "Models",
            "You can pick another model in any chat, and another effort in any thread.",
          ),
          modelRow(h, "Project chat", runsOn.chatModel, h.props, (value) =>
            Message.PickedChatModel({ value }),
          ),
          modelRow(
            h,
            "Threads",
            runsOn.model,
            h.props,
            (value) => Message.PickedModel({ value }),
            effortPick(h, runsOn, h.props),
          ),
        ),

        hasMessages(h.props.project)
          ? settingsRow(
              h,
              {
                label: "Let this project and other projects message each other",
                sub: "You see the first message to a project before it goes. Off also clears what you always allow.",
              },
              toggle(
                h,
                "Let this project and other projects message each other",
                messagesOn,
                Message.ToggledMessages({ on: !messagesOn }),
              ),
            )
          : null,

        hasGitHubComments(h.props.project)
          ? settingsRow(
              h,
              {
                label: "Let everyone with write access start work from GitHub",
                sub: "They mention the App in a comment on an issue or a pull request. Their threads use your models and this project's tools. The account that made the App can always do it.",
              },
              toggle(
                h,
                "Let everyone with write access start work from GitHub",
                commentsOn,
                Message.ToggledGitHubComments({ on: !commentsOn }),
              ),
            )
          : null,

        MergeSettings(h, {
          key: "merging",
          props: {
            projectId: h.props.project.id,
            mergeMethod: h.props.project.mergeMethod ?? "auto",
          },
        }),
        InForce(h, {
          key: "in-force",
          props: {
            projectId: h.props.project.id,
            deploys: h.props.project.deploys === true,
            limit: threadLimitText(h.props.project),
          },
        }),
      );
    },
  })
  .pipe(Component.provide([UpdateProject.layer]));

const PageMessage = UiSchema.TaggedEnum({});

export const ProjectSettingsPage = Html.component({
  name: "ProjectSettingsPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: PageMessage,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    credentials: { query: ListCredentials, args: () => ({}) },
    teamCredentials: {
      query: ListTeamCredentials,
      args: ({ queries }) =>
        AsyncResult.getOrElse(queries.project, () => null)?.sharing === undefined ? undefined : {},
    },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
    efforts: { query: ListModelEfforts, args: () => ({}) },
    controls: { query: GetControls, args: () => ({ projectId: null, threadId: null }) },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) => {
      const loading = h.section
        .class("page settings-page")
        .children(h.p.class("page-loading").children("Loading project"));

      // The form takes its fields from the project once, so it opens only when all of them are here.
      return AsyncResult.match(lastGood(h.queries.project), {
        onInitial: () => loading,
        onFailure: (failure) =>
          h.section
            .class("page settings-page")
            .children(loadFailed(h, failure, "This project did not load", PROJECT_GONE)),
        onSuccess: ({ value }) => {
          // A shared project runs on the organization's keys only.
          const credentials =
            value.sharing === undefined ? h.queries.credentials : h.queries.teamCredentials;

          if (
            isLoading(
              h.queries.project,
              credentials,
              h.queries.modelSettings,
              h.queries.efforts,
              h.queries.controls,
            )
          )
            return loading;

          return ProjectEditor(h, {
            key: value.id,
            props: {
              project: value,
              credentials: AsyncResult.getOrElse(credentials, (): ReadonlyArray<Credential> => []),
              modelSettings: AsyncResult.getOrElse(
                h.queries.modelSettings,
                () => EMPTY_MODEL_SETTINGS,
              ),
              efforts: AsyncResult.match(h.queries.efforts, {
                onInitial: () => null,
                onFailure: (): ReadonlyArray<ModelEfforts> => [],
                onSuccess: ({ value: known }) => known,
              }),
              usualEffort:
                AsyncResult.getOrElse(h.queries.controls, () => null)?.general.effort ?? null,
            },
          });
        },
      });
    },
  })
  .pipe(
    Component.provide([
      GetProject.layer,
      ListCredentials.layer,
      ListTeamCredentials.layer,
      GetModelSettings.layer,
      ListModelEfforts.layer,
      GetControls.layer,
      CreateCodeRepo.layer,
      GetCodeRepoAccess.layer,
    ]),
  );
