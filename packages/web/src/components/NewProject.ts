import type { Person } from "@farstep/contract/User";
import { type Credential, EMPTY_MODEL_SETTINGS } from "@farstep/contract/Credential";
import { ProjectId } from "@farstep/contract/Ids";
import {
  codeRepoNameOf,
  isCodeRepoName,
  ProjectSharing,
  Repository,
} from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { heldForm, holdForm, keepForm, readForm } from "../client/Forms.ts";
import { DiscardNewProject, NEW_PROJECT, SetUpProject } from "../client/NewProject.ts";
import { newProjectId } from "../client/PendingChat.ts";
import {
  GetMe,
  GetModelSettings,
  ListCredentials,
  ListPeople,
  ListTeamCredentials,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { formatBytes } from "../ui/Files.ts";
import { icon, type IconName, spinner } from "../ui/Icons.ts";
import { field } from "../ui/View.ts";
import { FocusField } from "./Focus.ts";
import { ModelMenu } from "./ModelMenu.ts";
import { choiceOf, newChatOptions, readNewChatModel } from "./Pages.ts";
import { accessChoices, noTeamKey, personRow } from "./ProjectPeople.ts";
import { RepoPicker } from "./Repositories.ts";
import { LayerFocus } from "./LayerFocus.ts";

const Navigation = Router.navigable(AppRoute);

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ChangedGoal: { value: Schema.String },
  ToggledPicker: {},
  ToggledCode: {},
  ChangedCodeName: { value: Schema.String },
  PickedRepo: { repository: Repository },
  RemovedRepo: { slug: Schema.String },
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  RemovedFile: { name: Schema.String },
  PickedAccess: { access: Schema.NullOr(ProjectSharing.fields.access) },
  ToggledPerson: { id: Schema.String },
  DraggedOver: { over: Schema.Boolean },
  PickedModel: { value: Schema.String },
  /** choice is the model as "credentialId|model", or "" when there is none. */
  Submitted: { choice: Schema.String },
  Finished: { error: Schema.NullOr(Schema.String) },
  /** Escape, the close button and a press beside the dialog: what is typed stays. */
  Closed: {},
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

/** One place the project's code can live. */
const codeChoice = (
  h: H,
  choice: { icon: IconName; title: string; text: string; on: boolean; press: Msg },
) =>
  h.button
    .class("np-choice", choice.on && "selected")
    .attr("type", "button")
    .attr("aria-pressed", choice.on ? "true" : "false")
    .on("click", choice.press)
    .children(
      icon(h, choice.icon, 17),
      h.span
        .class("np-choice-text")
        .children(
          h.span.class("np-choice-title").children(choice.title),
          h.span.class("np-choice-sub").children(choice.text),
        ),
    );

/** The new repository stored in Farstep, with its name to change. */
const codeRow = (h: H, name: string) =>
  h.li
    .key("code")
    .class("np-item")
    .children(
      icon(h, "cloud", 15),
      h.input
        .class("np-code-name")
        .attr("aria-label", "Name of the code in Farstep")
        .attr("placeholder", "name-of-the-code")
        .attr("autocomplete", "off")
        .attr("spellcheck", "false")
        .value(name)
        .on("input", ({ value }) => Message.ChangedCodeName({ value })),
      h.span.class("np-item-meta").children("New, in Farstep"),
      h.button
        .class("icon-button ctx-small")
        .attr("type", "button")
        .attr("aria-label", "Do not store code in Farstep")
        .on("click", Message.ToggledCode())
        .children(icon(h, "close", 13)),
    );

const repoRow = (h: H, repo: Repository) =>
  h.li
    .key(`r:${repo.slug}`)
    .class("np-item")
    .children(
      icon(h, "book", 15),
      h.span.class("np-item-name").children(repo.slug),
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

const Model = Schema.Struct({
  /** Made here, so a second try goes on with the same project. */
  id: ProjectId,
  name: Schema.String,
  /** The person typed a name: a picked repository does not replace it. */
  named: Schema.Boolean,
  goal: Schema.String,
  /** New code stored in Farstep goes with the project. */
  code: Schema.Boolean,
  /** The name typed for that code; null while it follows the project's name. */
  codeName: Schema.NullOr(Schema.String),
  repos: Schema.Array(Repository),
  files: Schema.Array(Schema.instanceOf(File)),
  /** Who else can use it; null for only this person. */
  access: Schema.NullOr(ProjectSharing.fields.access),
  people: Schema.Array(Schema.String),
  picking: Schema.Boolean,
  dragging: Schema.Boolean,
  /** The picked model as "credentialId|model"; null until a pick or a saved one. */
  picked: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});

type Model = typeof Model.Type;

/** What stays when the dialog closes. Files stay only for as long as the page. */
const Kept = Schema.Struct({
  id: Model.fields.id,
  name: Model.fields.name,
  named: Model.fields.named,
  goal: Model.fields.goal,
  code: Model.fields.code,
  codeName: Model.fields.codeName,
  repos: Model.fields.repos,
  access: Model.fields.access,
  people: Model.fields.people,
});

const newModel = (): Model => ({
  id: newProjectId(),
  name: "",
  named: false,
  goal: "",
  code: false,
  codeName: null,
  repos: [],
  files: [],
  access: null,
  people: [],
  picking: false,
  dragging: false,
  picked: readNewChatModel(),
  error: null,
});

const savedModel = (): Model => {
  const fresh = newModel();
  const kept = readForm(NEW_PROJECT, Kept);

  return {
    ...fresh,
    ...kept,
    files: heldForm(NEW_PROJECT, Model.fields.files) ?? [],
    picked: kept === null || kept.access === null ? fresh.picked : null,
  };
};

/** Changes the form, and keeps it in case the dialog closes. */
const edit = ($: Component.Step<Model, Msg, typeof Events.Type, never>, change: Partial<Model>) => {
  const model = { ...$.model, ...change };

  return $.set(model).run(keepForm(NEW_PROJECT, Kept, model), holdForm(NEW_PROJECT, model.files));
};

/** New project: a dialog over the page the person was on. It ends in the project's chat. */
export const NewProjectDialog = Html.component({
  name: "NewProjectDialog",
  model: Model,
  message: Message,
  events: Events,
  queries: {
    credentials: { query: ListCredentials, args: () => ({}) },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
    people: { query: ListPeople, args: () => ({}) },
    teamKeys: { query: ListTeamCredentials, args: () => ({}) },
  },
})
  .make({
    init: savedModel,
    update: {
      ChangedName: ($, { value }) =>
        edit($, { name: value, named: value.trim() !== "", error: null }),
      ChangedGoal: ($, { value }) => edit($, { goal: value }),
      ToggledPicker: ($) => $.evolve({ picking: (open) => !open }),
      ToggledCode: ($) => edit($, { code: !$.model.code, codeName: null, error: null }),
      ChangedCodeName: ($, { value }) => edit($, { codeName: value, error: null }),
      PickedRepo: ($, { repository }) =>
        edit($, {
          repos: [...$.model.repos.filter((item) => item.slug !== repository.slug), repository],
          picking: false,
          name: $.model.named ? $.model.name : (repository.slug.split("/").at(-1) ?? ""),
          named: true,
          error: null,
        }),
      RemovedRepo: ($, { slug }) =>
        edit($, { repos: $.model.repos.filter((item) => item.slug !== slug) }),
      AddedFiles: ($, { files }) =>
        edit($, {
          dragging: false,
          files: [
            ...$.model.files.filter((item) => files.every((file) => file.name !== item.name)),
            ...files,
          ],
        }),
      RemovedFile: ($, { name }) =>
        edit($, { files: $.model.files.filter((file) => file.name !== name) }),
      // The keys to choose a model from change with it.
      PickedAccess: ($, { access }) =>
        edit($, { access, error: null, picked: access === null ? readNewChatModel() : null }),
      ToggledPerson: ($, { id }) =>
        edit($, {
          people: $.model.people.includes(id)
            ? $.model.people.filter((item) => item !== id)
            : [...$.model.people, id],
          error: null,
        }),
      DraggedOver: ($, { over }) => $.evolve({ dragging: over }),
      PickedModel: ($, { value }) => $.evolve({ picked: value }),
      Submitted: ($, { choice }) => {
        const name = $.model.name.trim();

        if (name === "") return $.evolve({ error: "Give the project a name." });

        if ($.model.access === "members" && $.model.people.length === 0)
          return $.evolve({ error: "Add at least one person, or keep the project to yourself." });

        const code = $.model.code ? ($.model.codeName ?? codeRepoNameOf(name)).trim() : null;

        if (code !== null && !isCodeRepoName(code))
          return $.evolve({
            error: "Name the code with lower-case letters, digits, '.', '_' or '-'.",
          });

        return $.evolve({ error: null }).run(
          SetUpProject.make({
            id: $.model.id,
            name,
            code,
            repositories: $.model.repos,
            model: choiceOf(choice),
            files: $.model.files,
            share:
              $.model.access === null
                ? null
                : {
                    access: $.model.access,
                    members: $.model.access === "everyone" ? [] : $.model.people,
                  },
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
      Closed: ($) => $.emit(Events.Closed()),
      ClickedCancel: ($) =>
        $.run(DiscardNewProject.make({}).pipe(Command.map(() => Message.Closed()))),
      Navigated: ($) => $.model,
    },
    view: (h, model) => {
      const keys = model.access === null ? h.queries.credentials : h.queries.teamKeys;

      const choosing =
        AsyncResult.isInitial(keys) || AsyncResult.isInitial(h.queries.modelSettings);

      const { options, current } = newChatOptions(
        AsyncResult.getOrElse(keys, (): ReadonlyArray<Credential> => []),
        AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
        model.picked,
      );

      const busy = h.isRunning(SetUpProject);
      const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;

      const others = AsyncResult.getOrElse(
        h.queries.people,
        (): ReadonlyArray<Person> => [],
      ).filter((person) => person.id !== me?.id);

      const noKey =
        model.access !== null &&
        !choosing &&
        AsyncResult.isSuccess(h.queries.teamKeys) &&
        current === "";

      return h.div.class("sheet-layer np-layer").children(
        h.button
          .class("sheet-scrim")
          .attr("type", "button")
          .attr("aria-label", "Close")
          .on("click", Message.Closed()),
        h.form
          .class("auth-sheet np-sheet")
          .onMount(LayerFocus())
          .attr("role", "dialog")
          .attr("aria-modal", "true")
          .attr("aria-labelledby", "np-title")
          .on("submit", Message.Submitted({ choice: current }), {
            preventDefault: true,
          })
          // Files dropped anywhere on the dialog go to its Files box, which lights up.
          .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
          .on("dragenter", Message.DraggedOver({ over: true }))
          .on("dragleave", Message.DraggedOver({ over: false }))
          .on("drop", ({ files }) => Message.AddedFiles({ files }))
          .children(
            h.span.class("sheet-grip").attr("aria-hidden", "true"),
            h.div.class("np-head").children(
              h.h2.class("auth-sheet-title").attr("id", "np-title").children("New project"),
              h.button
                .class("icon-button")
                .attr("type", "button")
                .attr("aria-label", "Close")
                .on("click", Message.Closed())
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
                  .attr("placeholder", "Fix the slow search page, or think through an idea")
                  .value(model.goal)
                  .on("input", ({ value }) => Message.ChangedGoal({ value })),
                h.span.class("field-hint").children("The first message in the project's chat."),
              ),
              h.div
                .class("np-code")
                .attr("role", "group")
                .attr("aria-labelledby", "np-code-label")
                .children(
                  h.span
                    .class("field-label")
                    .attr("id", "np-code-label")
                    .children(...optional(h, "Where should the code live?")),
                  h.span
                    .class("field-hint")
                    .children(
                      "For ideas, research and writing, choose none. You can add code later.",
                    ),
                  h.div.class("np-choices").children(
                    codeChoice(h, {
                      icon: "cloud",
                      title: "In Farstep",
                      text: "Start new code, kept private in your Cloudflare account. No GitHub needed.",
                      on: model.code,
                      press: Message.ToggledCode(),
                    }),
                    codeChoice(h, {
                      icon: "book",
                      title: "On a Git host",
                      text: "Work on repositories you have on GitHub or GitLab.",
                      on: model.picking || model.repos.length > 0,
                      press: Message.ToggledPicker(),
                    }),
                  ),
                  model.code || model.repos.length > 0
                    ? h.ul.class("np-items").children(
                        model.code
                          ? codeRow(h, model.codeName ?? codeRepoNameOf(model.name))
                          : null,
                        model.repos.map((repo) => repoRow(h, repo)),
                      )
                    : null,
                  model.picking
                    ? RepoPicker(h, {
                        key: "picker",
                        props: { taken: model.repos.map((repo) => repo.slug) },
                        onEmit: {
                          Picked: ({ repository }) => Message.PickedRepo({ repository }),
                          Closed: () => Message.ToggledPicker(),
                        },
                      })
                    : null,
                ),
              h.div.class("np-context", model.dragging && "ctx-over").children(
                h.span.class("field-label").children(...optional(h, "Files")),
                model.files.length === 0
                  ? h.span
                      .class("field-hint")
                      .children("Files every thread can use. Drop them here.")
                  : h.ul.class("np-items").children(model.files.map((file) => fileRow(h, file))),
                h.div.class("np-add").children(
                  h.label.class("button button-small ctx-upload").children(
                    icon(h, "plus", 13, 2),
                    "Add files",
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
              // Alone on this Farstep there is nobody to share with.
              others.length === 0
                ? null
                : h.div.class("np-code").children(
                    h.span.class("field-label").children("Who can use it?"),
                    h.div.class("np-choices np-who").children(
                      codeChoice(h, {
                        icon: "person",
                        title: "Only you",
                        text: "Runs on your own sign-ins.",
                        on: model.access === null,
                        press: Message.PickedAccess({ access: null }),
                      }),
                    ),
                    accessChoices(h, model.access, (access) => Message.PickedAccess({ access })),
                    model.access === "members"
                      ? h.div.class("setting-list").children(
                          others.map((person) => {
                            const on = model.people.includes(person.id);

                            return personRow(
                              h,
                              person,
                              "",
                              h.button
                                .class("button button-small", on && "button-quiet")
                                .attr("type", "button")
                                .attr("aria-label", `${on ? "Remove" : "Add"} ${person.name}`)
                                .on("click", Message.ToggledPerson({ id: person.id }))
                                .children(on ? "Remove" : "Add"),
                            );
                          }),
                        )
                      : null,
                    noKey
                      ? noTeamKey(h, me?.role === "admin")
                      : model.access === null
                        ? null
                        : h.span
                            .class("field-hint")
                            .children(
                              "A shared project runs on your organization's keys. It cannot become private later.",
                            ),
                  ),
              model.error === null
                ? null
                : h.p.class("bad np-error").attr("role", "alert").children(model.error),
            ),
            h.div.class("np-foot").children(
              noKey || choosing
                ? null
                : current === ""
                  ? h.a
                      .class("model-picker")
                      .attr("href", AppRoute.Models.href())
                      .children(h.span.class("model-picker-model").children("Connect a model"))
                  : ModelMenu(h, {
                      key: "new-project-model",
                      props: {
                        options,
                        current,
                        note: "The project's threads start on this model. Each can use another.",
                        ariaLabel: "Model for this project",
                        effort: null,
                      },
                      onEmit: {
                        Picked: ({ value }) => Message.PickedModel({ value }),
                        PickedEffort: () => undefined,
                      },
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
                .disabled(busy || noKey)
                .children(busy ? spinner(h, 14) : null, busy ? "Creating" : "Create project"),
            ),
          ),
      );
    },
  })
  .pipe(
    Component.provide([
      SetUpProject.layer,
      ListCredentials.layer,
      GetModelSettings.layer,
      GetMe.layer,
      ListPeople.layer,
      ListTeamCredentials.layer,
    ]),
  );
