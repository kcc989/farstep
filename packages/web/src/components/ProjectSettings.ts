import {
  Credential,
  EMPTY_MODEL_SETTINGS,
  ModelChoice,
  ModelSettings,
} from "@farstep/contract/Credential";
import { Invalid } from "@farstep/contract/Errors";
import { CredentialId, ProjectId } from "@farstep/contract/Ids";
import {
  hueOf,
  iconOf,
  isCodeRepoName,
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
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CreateCodeRepo,
  GetCodeRepoAccess,
  GetModelSettings,
  GetProject,
  ListCredentials,
  ListTeamCredentials,
  UpdateProject,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { lookPicker } from "../ui/Look.ts";
import { AppRoute } from "../routes.ts";
import { MergeSettings } from "./Merging.ts";
import { modelOptions, optionName } from "./ModelMenu.ts";
import { RepoPicker } from "./Repositories.ts";
import { Dropdown } from "./Dropdown.ts";
import { effortsOf, InForce } from "./InForce.ts";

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
  PickedModel: { value: Schema.String },
  ClickedDiscard: {},
  ClickedSave: {},
  Saved: { ok: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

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
  model: Schema.NullOr(ModelChoice),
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
  model: project.model,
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

const isSame = (a: ModelChoice | null, b: ModelChoice | null) =>
  a?.credentialId === b?.credentialId && a?.model === b?.model;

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

const choiceOf = (value: string): ModelChoice | null => {
  const at = value.indexOf("|");

  return at < 1
    ? null
    : { credentialId: CredentialId.make(value.slice(0, at)), model: value.slice(at + 1) };
};

/** The model that work in this project starts with. */
const modelSetting = (
  h: H,
  model: ModelChoice | null,
  {
    credentials,
    modelSettings,
  }: {
    readonly credentials: ReadonlyArray<Credential>;
    readonly modelSettings: ModelSettings;
  },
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

  return h.div.class("model-default").children(
    Dropdown(h, {
      key: "model",
      props: {
        label: "Model",
        options: [
          ...(credential === undefined ? [{ value: "", label: "Choose a model" }] : []),
          ...options.map((option) => ({ value: option.value, label: optionName(option) })),
        ],
        value: current,
        disabled: credentials.length === 0,
      },
      onEmit: { Picked: ({ value }) => Message.PickedModel({ value }) },
    }),
    warning === null ? null : h.span.class("field-hint").children(warning),
  );
};

/** The editor, keyed by project: it starts from the loaded project. */
const ProjectEditor = Html.component({
  name: "ProjectEditor",
  props: Schema.Struct({
    project: Project,
    credentials: Schema.Array(Credential),
    modelSettings: ModelSettings,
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
      PickedModel: ($, { value }) => $.evolve({ model: choiceOf(value) }),
      ClickedDiscard: ($) => $.set(draftOf($.props.project)),
      ClickedSave: ($) =>
        $.evolve({ notice: null }).run(
          UpdateProject.make({
            projectId: $.props.project.id,
            name: $.model.name.trim() || "Untitled",
            instructions: $.model.instructions,
            repositories: $.model.repos,
            // The rest saves nothing about the model, which the project chat can have its own of.
            ...(isSame($.model.model, $.props.project.model)
              ? undefined
              : { model: $.model.model, orchestratorModel: null }),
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
                .children(
                  "Say anything else in the project chat, such as “review each change for security” or “update the dependencies every Monday”.",
                ),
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
          settingHead(h, "Instructions", "Rules that every thread follows."),
          h.textarea
            .attr("rows", "5")
            .attr("aria-label", "Instructions")
            .value(model.instructions)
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

        h.div
          .class("setting")
          .children(
            settingHead(
              h,
              "Model",
              "For the project chat and new threads. You can pick another one in any chat.",
            ),
            modelSetting(h, model.model, h.props),
          ),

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
            efforts: effortsOf(h.props.project),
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
      CreateCodeRepo.layer,
      GetCodeRepoAccess.layer,
    ]),
  );
