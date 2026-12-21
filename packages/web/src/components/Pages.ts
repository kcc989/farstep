import {
  type Credential,
  EMPTY_MODEL_SETTINGS,
  type ModelChoice,
  type ModelSettings,
  pickerModels,
} from "@farstep/contract/Credential";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Project } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SendWithFiles, StagedFile, StageFiles, UnstageFile } from "../client/Attachments.ts";
import { AwaitChatTitle } from "../client/ChatTitle.ts";
import {
  CreateProject,
  GetGitHub,
  GetLinear,
  GetModelSettings,
  GetPreferences,
  GetProject,
  ListCredentials,
  GetMe,
  ListProjects,
  UpdateProject,
} from "../client/Rpc.ts";
import { stagedFiles } from "./Attachments.ts";
import { ComposerFocus, PlusMenu } from "./Composer.ts";
import { holdChat, newProjectId, takeChat } from "../client/PendingChat.ts";
import {
  doneSteps,
  isFresh,
  MarkOnboarding,
  OnboardingMark,
  readOnboarding,
  type SetupFacts,
  type SetupStep,
  doneCount,
  stepsFor,
} from "../client/Onboarding.ts";
import { chatTitle, PendingMessage, pendingThread } from "./PendingChat.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { field } from "../ui/View.ts";
import { ModelMenu } from "./ModelMenu.ts";
import { VoiceInput, hasVoiceInput, hearsWith, withHeard } from "./VoiceInput.ts";
import { ThreadPage } from "./ThreadPage.ts";

const Navigation = Router.navigable(AppRoute);

/* ---------- Home: a new conversation, with no project ---------- */

/* The model a new chat starts on, as "credentialId|model". The last pick is kept on this device. */

const NEW_CHAT_MODEL_KEY = "farstep.newChatModel";

export const readNewChatModel = (): string | null => {
  try {
    return globalThis.localStorage.getItem(NEW_CHAT_MODEL_KEY);
  } catch {
    return null;
  }
};

const SaveNewChatModel = Command.make(
  "farstep/SaveNewChatModel",
  { args: { value: Schema.String } },
  ({ value }) =>
    Effect.sync(() => {
      try {
        globalThis.localStorage.setItem(NEW_CHAT_MODEL_KEY, value);
      } catch {
        // Private mode: the pick lasts for this page only.
      }
    }),
);

const choiceOf = (value: string): ModelChoice | null => {
  const [credentialId = "", model = ""] = value.split("|");

  return credentialId === "" || model === ""
    ? null
    : { credentialId: CredentialId.make(credentialId), model };
};

/** Every model the picker offers: each usable credential with its picker models. */
export const newChatOptions = (credentials: ReadonlyArray<Credential>, settings: ModelSettings) =>
  credentials
    .filter((credential) => credential.status !== "failed")
    .flatMap((credential) =>
      pickerModels(settings, credential.provider).map((model) => ({
        value: `${credential.id}|${model}`,
        model,
        credential,
      })),
    );

const NewChatMessage = UiSchema.TaggedEnum({
  ChangedDraft: { text: Schema.String },
  /** choice is the picker's model as "credentialId|model", or "" when there is none. */
  SubmittedDraft: { choice: Schema.String },
  PickedModel: { value: Schema.String },
  Navigated: {},
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  StagedFiles: { files: Schema.Array(StagedFile), error: Schema.NullOr(Schema.String) },
  RemovedFile: { file: StagedFile },
  DraggedOver: { over: Schema.Boolean },
  /** Voice input: words for the draft, or why there are none. */
  Dictated: { text: Schema.String, error: Schema.NullOr(Schema.String) },
  /** The credentials or chats loaded: a fresh deployment opens the welcome flow once. */
  LoadedSetup: {},
  ClosedSetupCard: {},
});

export const NewChatPage = Html.component({
  name: "NewChatPage",
  model: Schema.Struct({
    draft: Schema.String,
    files: Schema.Array(StagedFile),
    dragging: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The picked model as "credentialId|model"; null until a pick or a saved one. */
    picked: Schema.NullOr(Schema.String),
    /** This device's place in the welcome flow (client/Onboarding.ts). */
    onboarding: Schema.NullOr(OnboardingMark),
  }),
  message: NewChatMessage,
  queries: {
    credentials: {
      query: ListCredentials,
      args: () => ({}),
      onChange: () => NewChatMessage.LoadedSetup(),
    },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
    // Only read while the welcome flow is not done on this device.
    projects: {
      query: ListProjects,
      args: ({ model }) => (model.onboarding === "done" ? undefined : {}),
      onChange: () => NewChatMessage.LoadedSetup(),
    },
    github: {
      query: GetGitHub,
      args: ({ model }) => (model.onboarding === "seen" ? {} : undefined),
    },
    linear: {
      query: GetLinear,
      args: ({ model }) => (model.onboarding === "seen" ? {} : undefined),
    },
    preferences: {
      query: GetPreferences,
      args: ({ model }) => (model.onboarding === "seen" ? {} : undefined),
    },
  },
})
  .make({
    init: () => ({
      draft: "",
      files: [],
      dragging: false,
      error: null,
      picked: readNewChatModel(),
      onboarding: readOnboarding(),
    }),
    update: {
      ChangedDraft: ($, { text }) => $.evolve({ draft: text }),
      PickedModel: ($, { value }) =>
        $.evolve({ picked: value }).run(SaveNewChatModel.make({ value }).pipe(Command.asNoop)),
      /** Open the new chat's page at once; that page makes the chat and sends the message. */
      SubmittedDraft: ($, { choice }) => {
        const text = $.model.draft.trim();

        if (text === "" && $.model.files.length === 0) return $.model;

        const projectId = newProjectId();

        holdChat(projectId, { text, files: $.model.files, choice });

        return $.evolve({ draft: "", files: [], error: null }).run(
          Navigation.Chat.push({ params: { projectId } }).pipe(
            Command.map(() => NewChatMessage.Navigated()),
          ),
        );
      },
      Navigated: ($) => $.model,
      AddedFiles: ($, { files }) =>
        files.length === 0
          ? $.evolve({ dragging: false })
          : $.evolve({ dragging: false }).run(
              StageFiles.make({ files, already: $.model.files.length }).pipe(
                Command.map((result) => NewChatMessage.StagedFiles(result)),
              ),
            ),
      StagedFiles: ($, { files, error }) =>
        $.evolve({ files: (current) => [...current, ...files], error }),
      RemovedFile: ($, { file }) =>
        $.evolve({ files: (current) => current.filter((item) => item.id !== file.id) }).run(
          UnstageFile.make({ file }).pipe(Command.asNoop),
        ),
      DraggedOver: ($, { over }) => $.evolve({ dragging: over }),
      Dictated: ($, { text, error }) =>
        $.evolve({ draft: (draft) => withHeard(draft, text), error }),
      LoadedSetup: ($) => {
        if ($.model.onboarding !== null) return $.model;

        const fresh = isFresh({
          credentials: AsyncResult.getOrElse($.queries.credentials, () => null),
          projects: AsyncResult.getOrElse($.queries.projects, () => null),
          github: null,
          linear: null,
          preferences: null,
        });

        // The welcome page marks this device "seen", so Home opens it only once.
        return fresh
          ? $.evolve({ onboarding: "seen" }).run(
              Navigation.Welcome.replace({}).pipe(Command.map(() => NewChatMessage.Navigated())),
            )
          : $.model;
      },
      ClosedSetupCard: ($) =>
        $.evolve({ onboarding: "done" }).run(
          MarkOnboarding.make({ mark: "done" }).pipe(Command.asNoop),
        ),
    },
    view: (h, model) => {
      const credentials = AsyncResult.getOrElse(
        h.queries.credentials,
        (): ReadonlyArray<Credential> => [],
      );

      const options = newChatOptions(
        credentials,
        AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
      );

      const current = options.find((option) => option.value === model.picked) ?? options[0];

      const submit = NewChatMessage.SubmittedDraft({ choice: current?.value ?? "" });

      return h.section.class("page new-chat").children(
        model.onboarding === "seen"
          ? setupCard(
              h,
              stepsFor(AsyncResult.getOrElse(h.queries.me, () => null)?.member.role ?? null),
              {
                credentials: AsyncResult.getOrElse(h.queries.credentials, () => null),
                projects: AsyncResult.getOrElse(h.queries.projects, () => null),
                github: AsyncResult.getOrElse(h.queries.github, () => null),
                linear: AsyncResult.getOrElse(h.queries.linear, () => null),
                preferences: AsyncResult.getOrElse(h.queries.preferences, () => null),
              },
            )
          : null,
        h.h1.class("new-chat-title").children("What can I help with?"),
        h.form
          .class("new-chat-form")
          .on("submit", submit, { preventDefault: true })
          .children(
            h.div
              .class("composer", model.dragging && "composer-over")
              .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
              .on("dragenter", NewChatMessage.DraggedOver({ over: true }))
              .on("dragleave", NewChatMessage.DraggedOver({ over: false }))
              .on("drop", ({ files }) => NewChatMessage.AddedFiles({ files }))
              .children(
                stagedFiles(h, model.files, (file) => NewChatMessage.RemovedFile({ file })),
                h.div.class("composer-row").children(
                  PlusMenu(h, {
                    key: "plus",
                    props: { projectId: null, threadId: null },
                    onEmit: {
                      Files: ({ files }) => NewChatMessage.AddedFiles({ files }),
                      Started: () => NewChatMessage.AddedFiles({ files: [] }),
                    },
                  }),
                  h.textarea
                    .class("composer-input")
                    .attr("rows", "1")
                    .onMount(ComposerFocus())
                    .attr("placeholder", "How can I help you today?")
                    .attr("aria-label", "Message")
                    .value(model.draft)
                    .on("input", ({ value: text }) => NewChatMessage.ChangedDraft({ text }))
                    .on(
                      "paste",
                      ({ files }) =>
                        files.length > 0 ? NewChatMessage.AddedFiles({ files }) : undefined,
                      { preventDefault: true },
                    )
                    .on(
                      "keydown",
                      ({ key, shift, composing }) =>
                        key === "Enter" && !shift && !composing ? submit : undefined,
                      { preventDefault: true },
                    ),
                  hasVoiceInput(hearsWith(credentials))
                    ? VoiceInput(h, {
                        key: "voice-input",
                        props: { cloud: hearsWith(credentials) },
                        onEmit: {
                          Heard: ({ text }) => NewChatMessage.Dictated({ text, error: null }),
                          Failed: ({ reason }) =>
                            NewChatMessage.Dictated({ text: "", error: reason }),
                        },
                      })
                    : null,
                  h.button
                    .class("send-button")
                    .attr("type", "submit")
                    .attr("aria-label", "Send")
                    .disabled(model.draft.trim() === "" && model.files.length === 0)
                    .children(icon(h, "arrowUp", 16, 2.4)),
                ),
              ),
            h.div.class("composer-foot").children(
              model.error === null
                ? null
                : h.span.class("composer-notice").attr("role", "alert").children(model.error),
              h.span.class("spacer"),
              current === undefined
                ? h.a
                    .class("model-picker")
                    .attr("href", AppRoute.Settings.href())
                    .children(h.span.class("model-picker-model").children("Connect a model"))
                : ModelMenu(h, {
                    key: "new-chat-model",
                    props: {
                      options: options.map((option) => ({
                        value: option.value,
                        model: option.model,
                        provider: option.credential.provider,
                        label: option.credential.label,
                      })),
                      favorites:
                        AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS)
                          .favorites ?? [],
                      current: current.value,
                      defaultLabel: null,
                      defaultModel: null,
                      note: "New chats start on this model. Change the list in Settings > Models.",
                      ariaLabel: "Model for this chat",
                    },
                    onEmit: { Picked: ({ value }) => NewChatMessage.PickedModel({ value }) },
                  }),
            ),
          ),
        h.p
          .class("new-chat-alt")
          .children(
            "Working on code? ",
            h.a.attr("href", AppRoute.Projects.href()).children("Open a project"),
          ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListCredentials.layer,
      GetModelSettings.layer,
      ListProjects.layer,
      GetGitHub.layer,
      GetLinear.layer,
      GetPreferences.layer,
      GetMe.layer,
    ]),
  );

/** "Finish setting up" on Home, after the welcome flow was opened and left before the end. */
const setupCard = (
  h: Html.H<typeof NewChatMessage.Type>,
  steps: ReadonlyArray<SetupStep>,
  facts: SetupFacts,
) => {
  const done = doneSteps(facts);

  const count = doneCount(steps, done);

  if (count === steps.length) return null;

  return h.div.class("setup-card").children(
    h.span
      .class("setup-card-ring")
      .attr("aria-hidden", "true")
      .attr("style", `--setup-done: ${count / steps.length}`),
    h.div
      .class("setup-card-text")
      .children(
        h.span.class("setup-card-title").children("Finish setting up Farstep"),
        h.span
          .class("setup-card-meta")
          .children(
            done.has("model")
              ? `${count} of ${steps.length} steps done`
              : "Connect a model so chats can answer",
          ),
      ),
    h.a
      .class("button button-small", !done.has("model") && "button-primary")
      .attr("href", AppRoute.Welcome.href())
      .children("Continue"),
    h.button
      .class("icon-button")
      .attr("type", "button")
      .attr("aria-label", "Hide setup")
      .on("click", NewChatMessage.ClosedSetupCard())
      .children(icon(h, "close", 15)),
  );
};

/* ---------- Chat: a conversation, opened at once for a new one ---------- */

const ChatMessage = UiSchema.TaggedEnum({
  Created: { threadId: Schema.String },
  ModelSet: {},
  Sent: {},
  Failed: { reason: Schema.String },
  ClickedRetry: {},
  TitleChecked: {},
});

/**
 * A conversation's page. A chat just started on Home opens here before the
 * server has it: the first message shows at once while the chat is made and
 * the message sent, then the thread takes over.
 */
export const ChatPage = Html.component({
  name: "ChatPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    pending: Schema.NullOr(PendingMessage),
    /** The new chat's thread, once the server made it. */
    threadId: Schema.NullOr(Schema.String),
    /** The model picked on Home, as "credentialId|model", or "" for the default. */
    choice: Schema.String,
    /** The picked model is saved on the chat (or there was none to save). */
    modelSet: Schema.Boolean,
    sent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: ChatMessage,
})
  .make({
    init: ($) => {
      const held = takeChat($.props.projectId);
      const pending = held === null ? null : { text: held.text, files: held.files };
      const choice = held?.choice ?? "";

      const model = {
        pending,
        threadId: null,
        choice,
        modelSet: choiceOf(choice) === null,
        sent: false,
        error: null,
      };

      return pending === null
        ? $.set(model)
        : $.set(model).run(createChat($.props.projectId, pending));
    },
    update: {
      Created: ($, { threadId }) =>
        $.model.pending === null
          ? $.model
          : $.evolve({ threadId }).run(
              nextStep(
                $.props.projectId,
                threadId,
                $.model.choice,
                $.model.modelSet,
                $.model.pending,
              ),
            ),
      ModelSet: ($) =>
        $.model.pending === null || $.model.threadId === null
          ? $.model
          : $.evolve({ modelSet: true }).run(
              sendFirst($.props.projectId, ThreadId.make($.model.threadId), $.model.pending),
            ),
      Sent: ($) =>
        $.model.pending === null || $.model.pending.text.trim() === ""
          ? $.evolve({ sent: true })
          : $.evolve({ sent: true }).run(
              awaitTitle($.props.projectId, chatTitle($.model.pending.text)),
            ),
      TitleChecked: ($) => $.model,
      Failed: ($, { reason }) => $.evolve({ error: reason }),
      ClickedRetry: ($) => {
        const { pending, threadId, choice, modelSet } = $.model;

        if (pending === null) return $.model;

        return $.evolve({ error: null }).run(
          threadId === null
            ? createChat($.props.projectId, pending)
            : nextStep($.props.projectId, threadId, choice, modelSet, pending),
        );
      },
    },
    view: (h, model) => {
      if (model.pending === null)
        return ProjectPage(h, {
          key: `c-${h.props.projectId}`,
          props: { projectId: h.props.projectId },
        });

      if (model.threadId === null || model.error !== null)
        return pendingThread(
          h,
          model.pending,
          model.error === null ? null : { reason: model.error, retry: ChatMessage.ClickedRetry() },
        );

      return ThreadPage(h, {
        key: model.threadId,
        props: {
          projectId: h.props.projectId,
          threadId: ThreadId.make(model.threadId),
          pending: model.pending,
        },
      });
    },
  })
  .pipe(
    Component.provide([
      CreateProject.layer,
      UpdateProject.layer,
      SendWithFiles.layer,
      AwaitChatTitle.layer,
    ]),
  );

/** The server writes a better title after the first message: show it once it lands. */
const awaitTitle = (projectId: string, name: string) =>
  AwaitChatTitle.make({ projectId: ProjectId.make(projectId), name }).pipe(
    Command.map(() => ChatMessage.TitleChecked()),
  );

const createChat = (projectId: string, pending: PendingMessage) =>
  CreateProject.make({
    id: ProjectId.make(projectId),
    name: chatTitle(pending.text === "" ? (pending.files[0]?.name ?? "") : pending.text),
    instructions: "",
    repositories: [],
    kind: "conversation",
  }).pipe(
    Command.match({
      onSuccess: (project) => ChatMessage.Created({ threadId: project.orchestratorId }),
      onFailure: () => ChatMessage.Failed({ reason: "The chat could not be started." }),
    }),
  );

const setModel = (projectId: string, model: ModelChoice) =>
  UpdateProject.make({ projectId: ProjectId.make(projectId), model }).pipe(
    Command.match({
      onSuccess: () => ChatMessage.ModelSet(),
      onFailure: () => ChatMessage.Failed({ reason: "The model could not be set." }),
    }),
  );

/** After the chat exists: save the picked model if it isn't yet, else send the message. */
const nextStep = (
  projectId: string,
  threadId: string,
  choice: string,
  modelSet: boolean,
  pending: PendingMessage,
) => {
  const model = choiceOf(choice);

  return model === null || modelSet
    ? sendFirst(projectId, ThreadId.make(threadId), pending)
    : setModel(projectId, model);
};

const sendFirst = (projectId: string, threadId: ThreadId, pending: PendingMessage) =>
  SendWithFiles.make({ projectId, threadId, text: pending.text, files: pending.files }).pipe(
    Command.map((result) =>
      result.ok
        ? ChatMessage.Sent()
        : ChatMessage.Failed({ reason: result.error ?? "The message could not be sent." }),
    ),
  );

/* ---------- Projects: the project list ---------- */

const ProjectsMessage = UiSchema.TaggedEnum({});

export const ProjectsPage = Html.component({
  name: "ProjectsPage",
  model: Schema.Struct({}),
  message: ProjectsMessage,
  queries: { projects: { query: ListProjects, args: () => ({}) } },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) =>
      h.section.class("page").children(
        h.div
          .class("page-head")
          .children(
            h.div.class("page-head-text").children(h.h1.class("page-title").children("Projects")),
            h.a
              .class("button button-primary")
              .attr("href", AppRoute.NewProject.href())
              .children("New project"),
          ),
        AsyncResult.match(h.queries.projects, {
          onInitial: () => h.p.class("muted").children("Loading"),
          onFailure: () => h.p.class("muted").children("Projects could not be loaded."),
          onSuccess: ({ value }) => {
            const projects = value.filter((project) => project.kind !== "conversation");

            return projects.length === 0
              ? h.div
                  .class("empty")
                  .children(
                    h.h2.children("Start your first project"),
                    h.p.children(
                      "A project holds instructions, memory, context files, repositories and one environment. You talk to the project in its chat; it starts threads that do the work.",
                    ),
                  )
              : h.div.class("cards").children(
                  projects.map((project: Project) =>
                    h.a
                      .key(project.id)
                      .class("card")
                      .attr("href", AppRoute.Project.href({ params: { projectId: project.id } }))
                      .children(
                        h.h3.children(project.name),
                        h.p
                          .class("muted")
                          .children(
                            project.repositories.map((repo) => repo.slug).join(", ") ||
                              "No repository",
                          ),
                      ),
                  ),
                );
          },
        }),
      ),
  })
  .pipe(Component.provide(ListProjects.layer));

/* ---------- New project ---------- */

const NewProjectMessage = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  ChangedRepo: { value: Schema.String },
  ChangedBranch: { value: Schema.String },
  ChangedInstructions: { value: Schema.String },
  SubmittedForm: {},
  CreatedProject: { projectId: Schema.String },
  FailedCreate: { reason: Schema.String },
  Navigated: {},
});

export const NewProjectPage = Html.component({
  name: "NewProjectPage",
  model: Schema.Struct({
    name: Schema.String,
    repo: Schema.String,
    branch: Schema.String,
    instructions: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: NewProjectMessage,
})
  .make({
    init: () => ({ name: "", repo: "", branch: "main", instructions: "", error: null }),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value }),
      ChangedRepo: ($, { value }) => $.evolve({ repo: value }),
      ChangedBranch: ($, { value }) => $.evolve({ branch: value }),
      ChangedInstructions: ($, { value }) => $.evolve({ instructions: value }),
      SubmittedForm: ($) => {
        const name = $.model.name.trim();

        const repo = $.model.repo
          .trim()
          .replace(/^https:\/\/github\.com\//, "")
          .replace(/\.git$/, "");

        if (name === "") return $.evolve({ error: "Give the project a name." });

        if (repo !== "" && !/^[\w.-]+\/[\w.-]+$/.test(repo))
          return $.evolve({ error: "Use owner/name for the repository." });

        return $.evolve({ error: null }).run(
          CreateProject.make({
            name,
            instructions: $.model.instructions,
            repositories:
              repo === "" ? [] : [{ slug: repo, defaultBranch: $.model.branch.trim() || "main" }],
          }).pipe(
            Command.match({
              onSuccess: (project) => NewProjectMessage.CreatedProject({ projectId: project.id }),
              onFailure: () =>
                NewProjectMessage.FailedCreate({ reason: "The project could not be created." }),
            }),
          ),
        );
      },
      CreatedProject: ($, { projectId }) =>
        $.run(
          Navigation.Project.push({ params: { projectId } }).pipe(
            Command.map(() => NewProjectMessage.Navigated()),
          ),
        ),
      FailedCreate: ($, { reason }) => $.evolve({ error: reason }),
      Navigated: ($) => $.model,
    },
    view: (h, model) =>
      h.section.class("page narrow").children(
        h.h1.class("page-title").children("New project"),
        h.form
          .class("form")
          .on("submit", NewProjectMessage.SubmittedForm(), { preventDefault: true })
          .children(
            field(
              h,
              "Name",
              h.input
                .attr("autofocus", "")
                .value(model.name)
                .on("input", ({ value }) => NewProjectMessage.ChangedName({ value })),
            ),
            field(
              h,
              "Repository",
              h.input
                .attr("placeholder", "owner/name")
                .value(model.repo)
                .on("input", ({ value }) => NewProjectMessage.ChangedRepo({ value })),
              "A GitHub repository. Workers clone it, branch, and open pull requests.",
            ),
            field(
              h,
              "Default branch",
              h.input
                .value(model.branch)
                .on("input", ({ value }) => NewProjectMessage.ChangedBranch({ value })),
            ),
            field(
              h,
              "Instructions",
              h.textarea
                .attr("rows", "6")
                .value(model.instructions)
                .on("input", ({ value }) => NewProjectMessage.ChangedInstructions({ value })),
              "Standing instructions every thread in this project reads.",
            ),
            model.error === null
              ? null
              : h.p.class("bad").attr("role", "alert").children(model.error),
            h.div
              .class("form-actions")
              .children(
                h.button
                  .class("button button-primary")
                  .attr("type", "submit")
                  .disabled(h.isRunning(CreateProject))
                  .children("Create project"),
              ),
          ),
      ),
  })
  .pipe(Component.provide(CreateProject.layer));

/* ---------- Project: its orchestrator thread ---------- */

const ProjectMessage = UiSchema.TaggedEnum({});

export const ProjectPage = Html.component({
  name: "ProjectPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: ProjectMessage,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) =>
      AsyncResult.match(h.queries.project, {
        onInitial: () => h.div.class("thread-loading").children("Loading project"),
        onFailure: () =>
          h.div.class("thread-loading").children("This project could not be loaded."),
        onSuccess: ({ value }) =>
          ThreadPage(h, {
            key: value.orchestratorId,
            props: { projectId: value.id, threadId: ThreadId.make(value.orchestratorId) },
          }),
      }),
  })
  .pipe(Component.provide(GetProject.layer));
