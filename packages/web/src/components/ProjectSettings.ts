import {
  Credential,
  EMPTY_MODEL_SETTINGS,
  ModelSettings,
  pickerModels,
} from "@farstep/contract/Credential";
import { CredentialId, ProjectId } from "@farstep/contract/Ids";
import { Project, Repository } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetModelSettings, GetProject, ListCredentials, UpdateProject } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { MemoryBrowser } from "./Memory.ts";
import { modelName, providerName } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ChangedInstructions: { value: Schema.String },
  ClickedAddRepo: {},
  ChangedRepoDraft: { value: Schema.String },
  SubmittedRepo: {},
  ClosedRepo: {},
  ClickedRemoveRepo: { slug: Schema.String },
  PickedCredential: { id: Schema.String },
  PickedModel: { value: Schema.String },
  ClickedDiscard: {},
  ClickedSave: {},
  Saved: { ok: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Draft = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  repos: Schema.Array(Repository),
  repoOpen: Schema.Boolean,
  repoDraft: Schema.String,
  credentialId: Schema.String,
  model: Schema.String,
  notice: Schema.NullOr(Schema.String),
});

type Draft = typeof Draft.Type;

/** `owner/name`, `owner/name@branch` or a GitHub URL. */
export const parseRepo = (text: string) => {
  const line = text
    .trim()
    .replace(/^https:\/\/github\.com\//, "")
    .replace(/\.git$/, "");

  if (!/^[\w.-]+\/[\w.-]+(@[\w./-]+)?$/.test(line)) return null;

  const [slug = line, branch = "main"] = line.split("@");

  return { slug, defaultBranch: branch };
};

const draftOf = (project: Project): Draft => ({
  name: project.name,
  instructions: project.instructions,
  repos: project.repositories,
  repoOpen: false,
  repoDraft: "",
  credentialId: project.model?.credentialId ?? "",
  model: project.model?.model ?? "",
  notice: null,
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
      ChangedInstructions: ($, { value }) => $.evolve({ instructions: value }),
      ClickedAddRepo: ($) => $.evolve({ repoOpen: true, repoDraft: "" }),
      ChangedRepoDraft: ($, { value }) => $.evolve({ repoDraft: value }),
      SubmittedRepo: ($) => {
        const repo = parseRepo($.model.repoDraft);

        if (repo === null) return $.evolve({ notice: "Use owner/name, or owner/name@branch." });

        return $.evolve({
          repos: (repos) => [...repos.filter((item) => item.slug !== repo.slug), repo],
          repoOpen: false,
          repoDraft: "",
          notice: null,
        });
      },
      ClosedRepo: ($) => $.evolve({ repoOpen: false, repoDraft: "" }),
      ClickedRemoveRepo: ($, { slug }) =>
        $.evolve({ repos: (repos) => repos.filter((item) => item.slug !== slug) }),
      PickedCredential: ($, { id }) => {
        const credential = $.props.credentials.find((item) => item.id === id);

        const models =
          credential === undefined ? [] : pickerModels($.props.modelSettings, credential.provider);

        return $.evolve({
          credentialId: id,
          model: models.includes($.model.model) ? $.model.model : (models[0] ?? ""),
        });
      },
      PickedModel: ($, { value }) => $.evolve({ model: value }),
      ClickedDiscard: ($) => $.set(draftOf($.props.project)),
      ClickedSave: ($) =>
        $.evolve({ notice: null }).run(
          UpdateProject.make({
            projectId: $.props.project.id,
            name: $.model.name.trim() || "Untitled",
            instructions: $.model.instructions,
            repositories: $.model.repos,
            model:
              $.model.credentialId === "" || $.model.model.trim() === ""
                ? null
                : {
                    credentialId: CredentialId.make($.model.credentialId),
                    model: $.model.model.trim(),
                  },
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
      const { credentials, modelSettings } = h.props;
      const credential = credentials.find((item) => item.id === model.credentialId);

      const suggestions =
        credential === undefined ? [] : pickerModels(modelSettings, credential.provider);

      const models =
        model.model === "" || suggestions.includes(model.model)
          ? suggestions
          : [model.model, ...suggestions];

      const saving = h.isRunning(UpdateProject);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("Project settings"),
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

        h.label.class("field").children(
          h.span.class("setting-title").children("Name"),
          h.input.value(model.name).on("input", ({ value }) => Message.ChangedName({ value })),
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

        MemoryBrowser(h, {
          key: `memory-${h.props.project.id}`,
          props: {
            projectId: h.props.project.id,
            title: "Memory",
            sub: "What threads of this project know. They look it up when a task needs it and save what they learn. Facts about you go in general memory, under Settings, Memory.",
          },
        }),

        h.div.class("setting").children(
          settingHead(
            h,
            "Repositories",
            "Each worker thread clones these into its own workspace.",
            {
              label: "Add repository",
              message: Message.ClickedAddRepo(),
            },
          ),
          model.repoOpen
            ? h.form
                .class("cred-key-row")
                .on("submit", Message.SubmittedRepo(), { preventDefault: true })
                .children(
                  h.input
                    .class("mono")
                    .attr("aria-label", "Repository")
                    .attr("placeholder", "owner/name or owner/name@branch")
                    .value(model.repoDraft)
                    .on("input", ({ value }) => Message.ChangedRepoDraft({ value })),
                  h.button
                    .class("button button-quiet")
                    .attr("type", "button")
                    .on("click", Message.ClosedRepo())
                    .children("Cancel"),
                  h.button.class("button button-primary").attr("type", "submit").children("Add"),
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
                      h.span.class("set-row-meta mono").children(repo.defaultBranch),
                      h.button
                        .class("button button-quiet button-small")
                        .on("click", Message.ClickedRemoveRepo({ slug: repo.slug }))
                        .children("Remove"),
                    ),
                ),
              ),
        ),

        h.div.class("field-pair").children(
          h.label.class("field").children(
            h.span.class("setting-title").children("Default model"),
            h.select
              .attr("aria-label", "Default model")
              .disabled(models.length === 0)
              .on("change", ({ value }) => Message.PickedModel({ value }))
              .children(
                models.length === 0
                  ? h.option.attr("value", "").children("Pick a credential first")
                  : models.map((name) =>
                      h.option
                        .key(name)
                        .attr("value", name)
                        .selected(name === model.model)
                        .children(modelName(name)),
                    ),
              ),
            h.span.class("field-hint").children("Threads can override this."),
          ),
          h.label.class("field").children(
            h.span.class("setting-title").children("Default credential"),
            h.select
              .attr("aria-label", "Default credential")
              .on("change", ({ value }) => Message.PickedCredential({ id: value }))
              .children(
                h.option
                  .attr("value", "")
                  .selected(model.credentialId === "")
                  .children("Choose a credential"),
                credentials.map((item) =>
                  h.option
                    .key(item.id)
                    .attr("value", item.id)
                    .selected(item.id === model.credentialId)
                    .children(item.label || providerName[item.provider]),
                ),
              ),
            h.span
              .class("field-hint")
              .children(
                credentials.length === 0
                  ? "Add one under Credentials first."
                  : credential?.status === "failed"
                    ? "This credential needs a new sign-in."
                    : "Used when a thread names no other.",
              ),
          ),
        ),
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
                h.queries.credentials,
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
  .pipe(Component.provide([GetProject.layer, ListCredentials.layer, GetModelSettings.layer]));
