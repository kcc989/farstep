import { COMMON_EFFORTS, Effort, EFFORT_LABELS } from "@farstep/contract/Controls";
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
  MergeMethod,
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
} from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CreateCodeRepo,
  GetCodeRepoAccess,
  GetControls,
  GetModelSettings,
  GetProject,
  ListCredentials,
  ListTeamCredentials,
  ListModelEfforts,
  UpdateProject,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { lookPicker } from "../ui/Look.ts";
import { AppRoute } from "../routes.ts";
import { MergeSettings } from "./Merging.ts";
import { modelOptions, optionName } from "./ModelMenu.ts";
import { PrinciplesSetting } from "./Principles.ts";
import { RepoPicker } from "./Repositories.ts";

/** Who a model is for: the orchestrator (the project chat), or the threads it starts. */
const Role = Schema.Literals(["orchestrator", "thread"]);

type Role = typeof Role.Type;

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  /** The icon and color, beside the name. A pick is saved at once. */
  ToggledLook: {},
  PickedIcon: { icon: ProjectIcon },
  PickedHue: { hue: ProjectHue },
  /** The icon shows it; "Saved" would seem to cover the rest of the draft. */
  SavedLook: {},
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
  PickedModel: { role: Role, value: Schema.String },
  PickedEffort: { role: Role, value: Schema.String },
  PickedMergeMethod: { value: Schema.String },
  ClickedDiscard: {},
  ClickedSave: {},
  Saved: { ok: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/** One role's model and effort. A null effort is the default. */
const Runs = Schema.Struct({
  model: Schema.NullOr(ModelChoice),
  effort: Schema.NullOr(Effort),
});

type Runs = typeof Runs.Type;

const Draft = Schema.Struct({
  name: Schema.String,
  lookOpen: Schema.Boolean,
  instructions: Schema.String,
  repos: Schema.Array(Repository),
  repoOpen: Schema.Boolean,
  repoDraft: Schema.String,
  repoHost: RepositoryHost,
  repoImport: Schema.String,
  /** The clone command the owner asked for, for one stored repository. */
  clone: Schema.NullOr(Schema.Struct({ name: Schema.String, command: Schema.String })),
  cloneCopied: Schema.Boolean,
  orchestrator: Runs,
  thread: Runs,
  mergeMethod: MergeMethod,
  notice: Schema.NullOr(Schema.String),
});

type Draft = typeof Draft.Type;

const draftOf = (project: Project): Draft => ({
  name: project.name,
  lookOpen: false,
  instructions: project.instructions,
  repos: project.repositories,
  repoOpen: false,
  repoDraft: "",
  repoHost: "github",
  repoImport: "",
  clone: null,
  cloneCopied: false,
  orchestrator: {
    model: modelOf(project, "orchestrator"),
    effort: project.orchestratorEffort ?? null,
  },
  thread: { model: project.model, effort: project.threadEffort ?? null },
  mergeMethod: project.mergeMethod ?? "auto",
  notice: null,
});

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
      onFailure: () => Message.Saved({ ok: false }),
    }),
  );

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

const MERGE_LABELS: Record<MergeMethod, string> = {
  auto: "Follow the repository",
  squash: "Squash into one commit",
  merge: "Merge commit",
  rebase: "Rebase",
};

const ROLES: Record<Role, { readonly title: string; readonly sub: string }> = {
  orchestrator: {
    title: "Orchestrator model",
    sub: "Answers you in the project chat and starts threads.",
  },
  thread: {
    title: "Thread model",
    sub: "Does the work. You can pick another model in any thread.",
  },
};

const choiceOf = (value: string): ModelChoice | null => {
  const at = value.indexOf("|");

  return at < 1
    ? null
    : { credentialId: CredentialId.make(value.slice(0, at)), model: value.slice(at + 1) };
};

/** The effort levels a model takes. Empty: it has none to set. */
const effortsOf = (
  choice: ModelChoice | null,
  credentials: ReadonlyArray<Credential>,
  known: ReadonlyArray<ModelEfforts>,
): ReadonlyArray<Effort> => {
  const provider = credentials.find((item) => item.id === choice?.credentialId)?.provider;

  if (choice === null || provider === undefined) return [];

  return (
    known.find((item) => item.provider === provider && item.model === choice.model)?.efforts ??
    COMMON_EFFORTS
  );
};

/** One role's model and its effort, side by side. */
const roleSetting = (
  h: H,
  role: Role,
  { model, effort }: Runs,
  {
    credentials,
    modelSettings,
    modelEfforts,
    defaultEffort,
  }: {
    readonly credentials: ReadonlyArray<Credential>;
    readonly modelSettings: ModelSettings;
    readonly modelEfforts: ReadonlyArray<ModelEfforts>;
    readonly defaultEffort: Effort | null;
  },
) => {
  const { title, sub } = ROLES[role];
  const credential = credentials.find((item) => item.id === model?.credentialId);
  const efforts = effortsOf(model, credentials, modelEfforts);

  const { options, current } = modelOptions(
    modelSettings,
    credentials,
    credential === undefined ? null : model,
  );

  return h.div
    .key(role)
    .class("setting")
    .children(
      settingHead(h, title, sub),
      h.div.class("field-pair").children(
        h.label.class("field").children(
          h.span.class("field-hint").children("Model"),
          h.select
            .attr("aria-label", title)
            .disabled(credentials.length === 0)
            .on("change", ({ value }) => Message.PickedModel({ role, value }))
            .children(
              credential === undefined
                ? h.option.attr("value", "").selected(true).children("Choose a model")
                : null,
              options.map((option) =>
                h.option
                  .key(option.value)
                  .attr("value", option.value)
                  .selected(option.value === current)
                  .children(optionName(option)),
              ),
            ),
          credentials.length === 0
            ? h.span.class("field-hint").children("Add a credential in Settings first.")
            : credential?.status === "failed"
              ? h.span.class("field-hint").children("This credential needs a new sign-in.")
              : null,
        ),
        h.label.class("field").children(
          h.span.class("field-hint").children("Effort"),
          h.select
            .attr("aria-label", `${title} effort`)
            .disabled(efforts.length === 0)
            .on("change", ({ value }) => Message.PickedEffort({ role, value }))
            .children(
              h.option
                .attr("value", "")
                .selected(effort === null || efforts.length === 0)
                .children(
                  credential === undefined
                    ? "Choose a model first"
                    : efforts.length === 0
                      ? "Not available for this model"
                      : defaultEffort === null
                        ? "Model default"
                        : `Default (${EFFORT_LABELS[defaultEffort]})`,
                ),
              // A saved level that this model lacks still shows, so the menu tells what is saved.
              Effort.literals
                .filter(
                  (level) => efforts.includes(level) || (efforts.length > 0 && level === effort),
                )
                .map((level) =>
                  h.option
                    .key(level)
                    .attr("value", level)
                    .selected(level === effort)
                    .children(EFFORT_LABELS[level]),
                ),
            ),
        ),
      ),
    );
};

/** The editor, keyed by project: it starts from the loaded project. */
const ProjectEditor = Html.component({
  name: "ProjectEditor",
  props: Schema.Struct({
    project: Project,
    credentials: Schema.Array(Credential),
    modelSettings: ModelSettings,
    modelEfforts: Schema.Array(ModelEfforts),
    /** The effort from Settings, for a role with none of its own. */
    defaultEffort: Schema.NullOr(Effort),
  }),
  model: Draft,
  message: Message,
})
  .make({
    init: ($) => draftOf($.props.project),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      ToggledLook: ($) => $.evolve({ lookOpen: (open) => !open }),
      PickedIcon: ($, { icon: name }) => $.run(saveLook($.props.project.id, { icon: name })),
      PickedHue: ($, { hue }) => $.run(saveLook($.props.project.id, { hue })),
      SavedLook: ($) => $.model,
      ChangedInstructions: ($, { value }) => $.evolve({ instructions: value }),
      ClickedAddRepo: ($) => $.evolve({ repoOpen: true, repoDraft: "", repoImport: "" }),
      ChangedRepoDraft: ($, { value }) => $.evolve({ repoDraft: value }),
      PickedRepoHost: ($, { host }) => $.evolve({ repoHost: host, notice: null }),
      ChangedRepoImport: ($, { value }) => $.evolve({ repoImport: value }),
      // A stored repository is made at once, so the draft takes the saved list.
      CreatedRepo: ($, { repos }) =>
        $.evolve({ repos, repoOpen: false, repoDraft: "", repoImport: "", notice: null }),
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
        $.evolve({
          repos: (repos) => [...repos.filter((item) => item.slug !== repository.slug), repository],
          repoOpen: false,
          notice: null,
        }),
      ClosedRepo: ($) => $.evolve({ repoOpen: false, repoDraft: "" }),
      ClickedRemoveRepo: ($, { slug }) =>
        $.evolve({ repos: (repos) => repos.filter((item) => item.slug !== slug) }),
      PickedModel: ($, { role, value }) => {
        const choice = choiceOf(value);
        const { effort } = $.model[role];
        const efforts = effortsOf(choice, $.props.credentials, $.props.modelEfforts);

        // The effort stays when the new model has it too.
        const next: Runs = {
          model: choice,
          effort: effort !== null && efforts.includes(effort) ? effort : null,
        };

        return role === "orchestrator"
          ? $.evolve({ orchestrator: next })
          : $.evolve({ thread: next });
      },
      PickedEffort: ($, { role, value }) => {
        const next: Runs = {
          ...$.model[role],
          effort: Option.getOrNull(Schema.decodeUnknownOption(Effort)(value)),
        };

        return role === "orchestrator"
          ? $.evolve({ orchestrator: next })
          : $.evolve({ thread: next });
      },
      PickedMergeMethod: ($, { value }) =>
        $.evolve({
          mergeMethod: Option.getOrElse(
            Schema.decodeUnknownOption(MergeMethod)(value),
            () => "auto" as const,
          ),
        }),
      ClickedDiscard: ($) => $.set(draftOf($.props.project)),
      ClickedSave: ($) =>
        $.evolve({ notice: null }).run(
          UpdateProject.make({
            projectId: $.props.project.id,
            name: $.model.name.trim() || "Untitled",
            instructions: $.model.instructions,
            repositories: $.model.repos,
            model: $.model.thread.model,
            threadEffort: $.model.thread.effort,
            orchestratorModel: $.model.orchestrator.model,
            orchestratorEffort: $.model.orchestrator.effort,
            mergeMethod: $.model.mergeMethod,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        ),
      Saved: ($, { ok }) => $.evolve({ notice: done(ok) }),
    },
    view: (h, model) => {
      const saving = h.isRunning(UpdateProject);
      const creating = h.isRunning(CreateCodeRepo);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("General"),
              h.p
                .class("page-sub")
                .children(`Standing context every thread in ${h.props.project.name} starts with.`),
            ),
          h.div.class("button-row").children(
            model.notice === null ? null : h.span.class("save-notice").children(model.notice),
            h.button.class("button").on("click", Message.ClickedDiscard()).children("Discard"),
            h.button
              .class("button button-primary")
              .disabled(saving)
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
              .value(model.name)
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
          settingHead(
            h,
            "Instructions",
            "Rules every thread follows. Thread messages win where the two differ.",
          ),
          h.textarea
            .attr("rows", "5")
            .attr("aria-label", "Instructions")
            .value(model.instructions)
            .on("input", ({ value }) => Message.ChangedInstructions({ value })),
        ),

        h.div.class("setting").children(
          settingHead(
            h,
            "Repositories",
            "Each worker thread clones these into its own workspace. A repository can be on GitHub or stored in this Farstep.",
            {
              label: "Add repository",
              message: Message.ClickedAddRepo(),
            },
          ),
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
                      props: { taken: model.repos.map((repo) => repo.slug) },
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
          model.repos.length === 0
            ? h.p.class("setting-sub").children("No repositories yet.")
            : h.div.class("set-list").children(
                model.repos.map((repo) =>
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
                      repositoryHost(repo) === "farstep" &&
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

        h.props.project.repositories.length === 0
          ? null
          : PrinciplesSetting(h, {
              key: "principles",
              props: { projectId: h.props.project.id },
            }),

        h.div.class("setting").children(
          settingHead(
            h,
            "Merge method",
            "How a thread's change goes into the default branch. If a GitHub repository does not allow your choice, Farstep uses a method that it allows.",
          ),
          h.select
            .attr("aria-label", "Merge method")
            .on("change", ({ value }) => Message.PickedMergeMethod({ value }))
            .children(
              MergeMethod.literals.map((method) =>
                h.option
                  .key(method)
                  .attr("value", method)
                  .selected(method === model.mergeMethod)
                  .children(MERGE_LABELS[method]),
              ),
            ),
        ),

        MergeSettings(h, {
          key: "merging",
          props: {
            projectId: h.props.project.id,
            repositories: h.props.project.repositories.map((repo) => repo.slug),
          },
        }),

        Role.literals.map((role) => roleSetting(h, role, model[role], h.props)),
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
    modelEfforts: { query: ListModelEfforts, args: () => ({}) },
    controls: { query: GetControls, args: () => ({ projectId: null, threadId: null }) },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) =>
      AsyncResult.match(h.queries.project, {
        onInitial: () =>
          h.section
            .class("page settings-page")
            .children(h.p.class("page-loading").children("Loading project")),
        onFailure: () =>
          h.section
            .class("page settings-page")
            .children(h.p.class("bad").children("This project could not be loaded.")),
        onSuccess: ({ value }) =>
          ProjectEditor(h, {
            key: value.id,
            props: {
              project: value,
              credentials: AsyncResult.getOrElse(
                // A shared project runs on the organization's keys only.
                value.sharing === undefined ? h.queries.credentials : h.queries.teamCredentials,
                (): ReadonlyArray<Credential> => [],
              ),
              modelSettings: AsyncResult.getOrElse(
                h.queries.modelSettings,
                () => EMPTY_MODEL_SETTINGS,
              ),
              modelEfforts: AsyncResult.getOrElse(
                h.queries.modelEfforts,
                (): ReadonlyArray<ModelEfforts> => [],
              ),
              defaultEffort: AsyncResult.match(h.queries.controls, {
                onInitial: () => null,
                onFailure: () => null,
                onSuccess: ({ value: view }) => view.general.effort ?? null,
              }),
            },
          }),
      }),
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
