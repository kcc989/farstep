import { type Credential, EMPTY_MODEL_SETTINGS } from "@farstep/contract/Credential";
import { ProjectId } from "@farstep/contract/Ids";
import { Repository } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SetUpProject } from "../client/NewProject.ts";
import { newProjectId } from "../client/PendingChat.ts";
import { GetModelSettings, ListCredentials } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { formatBytes } from "../ui/Files.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { field } from "../ui/View.ts";
import { FocusField } from "./Focus.ts";
import { ModelMenu } from "./ModelMenu.ts";
import { choiceOf, newChatOptions, readNewChatModel } from "./Pages.ts";
import { BranchSelect, RepoPicker } from "./Repositories.ts";

const Navigation = Router.navigable(AppRoute);

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ChangedGoal: { value: Schema.String },
  ToggledPicker: {},
  PickedRepo: { repository: Repository },
  PickedBranch: { slug: Schema.String, branch: Schema.String },
  RemovedRepo: { slug: Schema.String },
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemovedFile: { name: Schema.String },
  DraggedOver: { over: Schema.Boolean },
  PickedModel: { value: Schema.String },
  /** choice is the model as "credentialId|model", or "" when there is none. */
  Submitted: { choice: Schema.String },
  Finished: { error: Schema.NullOr(Schema.String) },
  ClickedCancel: {},
  Navigated: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Events = UiSchema.TaggedEnum({ Closed: {} });

const FilePicker = Html.ref("NewProjectFiles", "input");

const optional = (h: H, label: string) => [
  label,
  " ",
  h.span.class("field-optional").children("(optional)"),
];

const repoRow = (h: H, repo: Repository) =>
  h.li
    .key(`r:${repo.slug}`)
    .class("np-item")
    .children(
      icon(h, "book", 15),
      h.span.class("np-item-name").children(repo.slug),
      BranchSelect(h, {
        key: `branch-${repo.slug}`,
        props: { slug: repo.slug, branch: repo.defaultBranch },
        onEmit: { Picked: ({ branch }) => Message.PickedBranch({ slug: repo.slug, branch }) },
      }),
      h.button
        .class("icon-button ctx-small")
        .attr("type", "button")
        .attr("aria-label", `Remove ${repo.slug}`)
        .on("click", Message.RemovedRepo({ slug: repo.slug }))
        .children(icon(h, "close", 13)),
    );

const fileRow = (h: H, file: File) =>
  h.li
    .key(`f:${file.name}`)
    .class("np-item")
    .children(
      icon(h, "file", 15),
      h.span.class("np-item-name").children(file.name),
      h.span.class("np-item-meta").children(formatBytes(file.size)),
      h.button
        .class("icon-button ctx-small")
        .attr("type", "button")
        .attr("aria-label", `Remove ${file.name}`)
        .on("click", Message.RemovedFile({ name: file.name }))
        .children(icon(h, "close", 13)),
    );

/** New project: a dialog over the page the person was on. It ends in the project's chat. */
export const NewProjectDialog = Html.component({
  name: "NewProjectDialog",
  model: Schema.Struct({
    /** Made here, so a second try goes on with the same project. */
    id: ProjectId,
    name: Schema.String,
    /** The person typed a name: a picked repository does not replace it. */
    named: Schema.Boolean,
    goal: Schema.String,
    repos: Schema.Array(Repository),
    files: Schema.Array(Schema.instanceOf(File)),
    picking: Schema.Boolean,
    dragging: Schema.Boolean,
    /** The picked model as "credentialId|model"; null until a pick or a saved one. */
    picked: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    credentials: { query: ListCredentials, args: () => ({}) },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      id: newProjectId(),
      name: "",
      named: false,
      goal: "",
      repos: [],
      files: [],
      picking: false,
      dragging: false,
      picked: readNewChatModel(),
      error: null,
    }),
    update: {
      ChangedName: ($, { value }) =>
        $.evolve({ name: value, named: value.trim() !== "", error: null }),
      ChangedGoal: ($, { value }) => $.evolve({ goal: value }),
      ToggledPicker: ($) => $.evolve({ picking: (open) => !open }),
      PickedRepo: ($, { repository }) =>
        $.evolve({
          repos: (repos) => [...repos.filter((item) => item.slug !== repository.slug), repository],
          picking: false,
          name: $.model.named ? $.model.name : (repository.slug.split("/")[1] ?? ""),
          named: true,
          error: null,
        }),
      PickedBranch: ($, { slug, branch }) =>
        $.evolve({
          repos: (repos) =>
            repos.map((item) => (item.slug === slug ? { ...item, defaultBranch: branch } : item)),
        }),
      RemovedRepo: ($, { slug }) =>
        $.evolve({ repos: (repos) => repos.filter((item) => item.slug !== slug) }),
      AddedFiles: ($, { files }) =>
        $.evolve({
          dragging: false,
          files: (current) => [
            ...current.filter((item) => files.every((file) => file.name !== item.name)),
            ...files,
          ],
        }),
      RemovedFile: ($, { name }) =>
        $.evolve({ files: (files) => files.filter((file) => file.name !== name) }),
      DraggedOver: ($, { over }) => $.evolve({ dragging: over }),
      PickedModel: ($, { value }) => $.evolve({ picked: value }),
      Submitted: ($, { choice }) => {
        const name = $.model.name.trim();

        if (name === "") return $.evolve({ error: "Give the project a name." });

        return $.evolve({ error: null }).run(
          SetUpProject.make({
            id: $.model.id,
            name,
            repositories: $.model.repos,
            model: choiceOf(choice),
            files: $.model.files,
            message: $.model.goal.trim(),
          }).pipe(Command.map((error) => Message.Finished({ error }))),
        );
      },
      // Replaces /new, so Back goes to the page the dialog opened on.
      Finished: ($, { error }) =>
        error === null
          ? $.run(
              Navigation.Project.replace({ params: { projectId: $.model.id } }).pipe(
                Command.map(() => Message.Navigated()),
              ),
            )
          : $.evolve({ error }),
      ClickedCancel: ($) => $.emit(Events.Closed()),
      Navigated: ($) => $.model,
    },
    view: (h, model) => {
      const settings = AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS);

      const options = newChatOptions(
        AsyncResult.getOrElse(h.queries.credentials, (): ReadonlyArray<Credential> => []),
        settings,
      );

      const current = options.find((option) => option.value === model.picked) ?? options[0];
      const busy = h.isRunning(SetUpProject);
      const empty = model.repos.length === 0 && model.files.length === 0;

      return h.div.class("sheet-layer np-layer").children(
        h.button
          .class("sheet-scrim")
          .attr("type", "button")
          .attr("aria-label", "Close")
          .on("click", Message.ClickedCancel()),
        h.form
          .class("auth-sheet np-sheet")
          .attr("role", "dialog")
          .attr("aria-modal", "true")
          .attr("aria-labelledby", "np-title")
          .on("submit", Message.Submitted({ choice: current?.value ?? "" }), {
            preventDefault: true,
          })
          .children(
            h.span.class("sheet-grip").attr("aria-hidden", "true"),
            h.div.class("np-head").children(
              h.h2.class("auth-sheet-title").attr("id", "np-title").children("New project"),
              h.button
                .class("icon-button")
                .attr("type", "button")
                .attr("aria-label", "Close")
                .on("click", Message.ClickedCancel())
                .children(icon(h, "close", 17)),
            ),
            h.div.class("np-body").children(
              field(
                h,
                "Name",
                h.input
                  .onMount(FocusField())
                  .attr("placeholder", "API performance")
                  .attr("autocomplete", "off")
                  .value(model.name)
                  .on("input", ({ value }) => Message.ChangedName({ value })),
              ),
              h.label.class("field").children(
                h.span
                  .class("field-label")
                  .children(...optional(h, "What do you want to work on?")),
                h.textarea
                  .attr("rows", "3")
                  .attr("placeholder", "Find out why the search page is slow, and fix it")
                  .value(model.goal)
                  .on("input", ({ value }) => Message.ChangedGoal({ value })),
                h.span.class("field-hint").children("The first message in the project's chat."),
              ),
              h.div
                .class("np-context", model.dragging && "ctx-over")
                .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
                .on("dragenter", Message.DraggedOver({ over: true }))
                .on("dragleave", Message.DraggedOver({ over: false }))
                .on("drop", ({ files }) => Message.AddedFiles({ files }))
                .children(
                  h.span.class("field-label").children(...optional(h, "Context")),
                  empty
                    ? h.span
                        .class("field-hint")
                        .children("Repositories and files every thread can use. Drop files here.")
                    : h.ul.class("np-items").children(
                        model.repos.map((repo) => repoRow(h, repo)),
                        model.files.map((file) => fileRow(h, file)),
                      ),
                  model.picking
                    ? RepoPicker(h, {
                        key: "picker",
                        props: { taken: model.repos.map((repo) => repo.slug) },
                        onEmit: {
                          Picked: ({ repository }) => Message.PickedRepo({ repository }),
                          Closed: () => Message.ToggledPicker(),
                        },
                      })
                    : h.div.class("np-add").children(
                        h.button
                          .class("button button-small")
                          .attr("type", "button")
                          .on("click", Message.ToggledPicker())
                          .children(icon(h, "plus", 13, 2), "GitHub repository"),
                        h.label.class("button button-small ctx-upload").children(
                          icon(h, "plus", 13, 2),
                          "Files",
                          h.input
                            .ref(FilePicker)
                            .attr("type", "file")
                            .attr("multiple", "multiple")
                            .class("ctx-file-input")
                            .value("")
                            .on("change", ({ files }) => Message.AddedFiles({ files })),
                        ),
                      ),
                ),
              model.error === null
                ? null
                : h.p.class("bad np-error").attr("role", "alert").children(model.error),
            ),
            h.div.class("np-foot").children(
              current === undefined
                ? h.a
                    .class("model-picker")
                    .attr("href", AppRoute.Settings.href())
                    .children(h.span.class("model-picker-model").children("Connect a model"))
                : ModelMenu(h, {
                    key: "new-project-model",
                    props: {
                      options: options.map((option) => ({
                        value: option.value,
                        model: option.model,
                        provider: option.credential.provider,
                        label: option.credential.label,
                      })),
                      favorites: settings.favorites ?? [],
                      current: current.value,
                      defaultLabel: null,
                      defaultModel: null,
                      note: "The project's threads start on this model. Each can use another.",
                      ariaLabel: "Model for this project",
                    },
                    onEmit: { Picked: ({ value }) => Message.PickedModel({ value }) },
                  }),
              h.span.class("spacer"),
              h.button
                .class("button")
                .attr("type", "button")
                .on("click", Message.ClickedCancel())
                .children("Cancel"),
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(busy)
                .children(busy ? spinner(h, 14) : null, busy ? "Creating" : "Create project"),
            ),
          ),
      );
    },
  })
  .pipe(Component.provide([SetUpProject.layer, ListCredentials.layer, GetModelSettings.layer]));
