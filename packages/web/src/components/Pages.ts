import {
  type Credential,
  EMPTY_MODEL_SETTINGS,
  type ModelChoice,
  type ModelSettings,
  offerFor,
  offersOf,
} from "@farstep/contract/Credential";
import { Effort } from "@farstep/contract/Controls";
import { GENERAL_SCOPE } from "@farstep/contract/Customization";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import { hueOf, iconOf, type Project } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  filesOfPaste,
  SendWithFiles,
  StagedFile,
  StageFiles,
  UnstageFile,
} from "../client/Attachments.ts";
import { AwaitChatTitle } from "../client/ChatTitle.ts";
import {
  CreateProject,
  GetGitHub,
  GetCloudflare,
  GetLinear,
  GetControls,
  ListModelEfforts,
  GetModelSettings,
  GetPreferences,
  GetProject,
  ListCredentials,
  ListCustomizations,
  GetMe,
  ListProjects,
  UpdateProject,
} from "../client/Rpc.ts";
import { FilesNear } from "../client/FilesNear.ts";
import { joinDrafts } from "../client/Drafts.ts";
import { NEW_CHAT, wordsFor } from "../client/Words.ts";
import { dropHint, stagedFiles } from "./Attachments.ts";
import { ComposerFocus, FocusNewChat, PlusMenu, slashMenu } from "./Composer.ts";
import { newChatRows, replaceToken, SlashItem, tokenOf } from "../ui/Slash.ts";
import { holdChat, newProjectId, sentChat, takeChat } from "../client/PendingChat.ts";
import {
  doneSteps,
  FIRST_STEPS,
  isFresh,
  keepFirstMessage,
  keepStep,
  laterStepsFor,
  MarkOnboarding,
  OnboardingMark,
  readOnboarding,
  type SetupFacts,
  SetupStep,
  doneCount,
} from "../client/Onboarding.ts";
import { chatTitle, PendingMessage, pendingThread } from "./PendingChat.ts";
import { AppRoute } from "../routes.ts";
import { greeting } from "../ui/Greeting.ts";
import { icon, mark } from "../ui/Icons.ts";
import { menuEffort, ModelMenu, modelOptions } from "./ModelMenu.ts";
import { VoiceInput, hasVoiceInput, hearsWith, withHeard } from "./VoiceInput.ts";
import { ThreadPage, untilLoaded } from "./Lazy.ts";
import {
  CHAT_GONE,
  failedScreen,
  failureOf,
  loadFailed,
  PROJECT_GONE,
  lastGood,
} from "./LoadFailed.ts";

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

export const choiceOf = (value: string): ModelChoice | null => {
  const [credentialId = "", model = ""] = value.split("|");

  return credentialId === "" || model === ""
    ? null
    : { credentialId: CredentialId.make(credentialId), model };
};

/** The picker of something new: the saved pick while its model is offered, else the first. */
export const newChatOptions = (
  credentials: ReadonlyArray<Credential>,
  settings: ModelSettings,
  picked: string | null,
) => {
  const chosen = picked === null ? null : choiceOf(picked);
  const offers = offersOf(settings, credentials);
  // A pick that is no longer in the list is not kept: nothing runs on it yet.
  const kept = offerFor(offers, chosen) === undefined ? null : chosen;
  const { options, current } = modelOptions(settings, credentials, kept);

  return { options, current: current === "" ? (options[0]?.value ?? "") : current };
};

const NewChatMessage = UiSchema.TaggedEnum({
  /** Words from search, for the message box. */
  GotWords: { text: Schema.String },
  ChangedDraft: { text: Schema.String },
  MovedSlash: { delta: Schema.Number },
  PickedSlash: { item: SlashItem },
  ClosedSlash: {},
  /** choice is the picker's model as "credentialId|model", or "" when there is none. */
  SubmittedDraft: { choice: Schema.String, effort: Schema.NullOr(Effort) },
  PickedEffort: { effort: Effort },
  PickedModel: { value: Schema.String },
  Navigated: {},
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  StagedFiles: { files: Schema.Array(StagedFile), error: Schema.NullOr(Schema.String) },
  RemovedFile: { file: StagedFile },
  DraggedOver: { over: Schema.Boolean },
  /** Files are dragged somewhere over the window, or no more. */
  DraggedFiles: { here: Schema.Boolean },
  /** Voice input: words for the draft, or why there are none. */
  Dictated: { text: Schema.String, error: Schema.NullOr(Schema.String) },
  /** The credentials or chats loaded: a fresh deployment opens the welcome flow once. */
  LoadedSetup: {},
  OpenedSetup: { step: SetupStep },
  ClosedSetupCard: {},
});

export const NewChatPage = Html.component({
  name: "NewChatPage",
  model: Schema.Struct({
    /** When the page opened: its greeting stays the same while it is open. */
    openedAt: Schema.Number,
    draft: Schema.String,
    slashIndex: Schema.Number,
    slashClosed: Schema.Boolean,
    files: Schema.Array(StagedFile),
    dragging: Schema.Boolean,
    /** Files are dragged somewhere over the window. */
    filesNear: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The picked model as "credentialId|model"; null until a pick or a saved one. */
    picked: Schema.NullOr(Schema.String),
    effort: Schema.NullOr(Effort),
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
    controls: { query: GetControls, args: () => ({ projectId: null, threadId: null }) },
    efforts: { query: ListModelEfforts, args: () => ({}) },
    // Only read when the person types a `/`.
    customizations: {
      query: ListCustomizations,
      args: ({ model }) =>
        tokenOf(model.draft)?.kind === "slash"
          ? { projectId: ProjectId.make(GENERAL_SCOPE) }
          : undefined,
    },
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
    cloudflare: {
      query: GetCloudflare,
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
      openedAt: Date.now(),
      draft: "",
      slashIndex: 0,
      slashClosed: false,
      files: [],
      dragging: false,
      filesNear: false,
      error: null,
      picked: readNewChatModel(),
      effort: null,
      onboarding: readOnboarding(),
    }),
    update: {
      ChangedDraft: ($, { text }) => $.evolve({ draft: text, slashIndex: 0, slashClosed: false }),
      // What was typed in the box stays.
      GotWords: ($, { text }) =>
        $.evolve({
          draft: (draft) => joinDrafts(draft, text),
          slashIndex: 0,
          slashClosed: false,
        }).run(FocusNewChat.make().pipe(Command.asNoop)),
      MovedSlash: ($, { delta }) => $.evolve({ slashIndex: (index) => Math.max(0, index + delta) }),
      PickedSlash: ($, { item }) =>
        SlashItem.guards.Insert(item)
          ? $.evolve({ draft: replaceToken($.model.draft, item.text), slashIndex: 0 })
          : $.model,
      ClosedSlash: ($) => $.evolve({ slashClosed: true }),
      PickedEffort: ($, { effort }) => $.evolve({ effort }),
      PickedModel: ($, { value }) =>
        $.evolve({ picked: value }).run(SaveNewChatModel.make({ value }).pipe(Command.asNoop)),
      /** Open the new chat's page at once; that page makes the chat and sends the message. */
      SubmittedDraft: ($, { choice, effort }) => {
        const text = $.model.draft.trim();

        if (text === "" && $.model.files.length === 0) return $.model;

        // Nothing can answer yet: go to the model step, and keep the words for the chat step.
        // Files cannot come along, so with files the person stays here and is told.
        if (AsyncResult.getOrElse($.queries.credentials, () => null)?.length === 0) {
          if ($.model.files.length > 0)
            return $.evolve({ error: "Connect a model first, then send this." });

          keepFirstMessage(text);
          keepStep("model");

          return $.run(
            Navigation.Welcome.push({}).pipe(Command.map(() => NewChatMessage.Navigated())),
          );
        }

        const projectId = newProjectId();

        holdChat(projectId, { text, files: $.model.files, choice, effort: effort ?? undefined });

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
      DraggedFiles: ($, { here }) => $.evolve({ filesNear: here }),
      Dictated: ($, { text, error }) =>
        $.evolve({ draft: (draft) => withHeard(draft, text), error }),
      LoadedSetup: ($) => {
        if ($.model.onboarding !== null) return $.model;

        const fresh = isFresh({
          credentials: AsyncResult.getOrElse($.queries.credentials, () => null),
          projects: AsyncResult.getOrElse($.queries.projects, () => null),
          github: null,
          linear: null,
          cloudflare: null,
          preferences: null,
          member: null,
        });

        // The welcome page marks this device "seen", so Home opens it only once.
        return fresh
          ? $.evolve({ onboarding: "seen" }).run(
              Navigation.Welcome.replace({}).pipe(Command.map(() => NewChatMessage.Navigated())),
            )
          : $.model;
      },
      OpenedSetup: ($, { step }) => {
        keepStep(step);

        return $.run(
          Navigation.Welcome.push({}).pipe(Command.map(() => NewChatMessage.Navigated())),
        );
      },
      ClosedSetupCard: ($) =>
        $.evolve({ onboarding: "done" }).run(
          MarkOnboarding.make({ mark: "done" }).pipe(Command.asNoop),
        ),
    },
    subscriptions: () => [
      Subscription.make("words", NEW_CHAT, (to) =>
        wordsFor(to).pipe(Stream.map((text) => NewChatMessage.GotWords({ text }))),
      ),
    ],
    view: (h, model) => {
      const credentials = AsyncResult.getOrElse(
        h.queries.credentials,
        (): ReadonlyArray<Credential> => [],
      );

      const { options, current } = newChatOptions(
        credentials,
        AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
        model.picked,
      );

      const controls = AsyncResult.getOrElse(h.queries.controls, () => null);
      const known = AsyncResult.getOrElse(h.queries.efforts, () => null);

      const effort = menuEffort(
        credentials,
        choiceOf(current),
        controls === null || known === null
          ? undefined
          : { known, wanted: model.effort ?? controls.general.effort ?? null },
      );

      const submit = NewChatMessage.SubmittedDraft({
        choice: current,
        effort: model.effort === null ? null : (effort?.current ?? null),
      });

      // Null until the list is there.
      const customizations = AsyncResult.match(h.queries.customizations, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) => value.items,
      });

      const rows = model.slashClosed ? [] : newChatRows(model.draft, customizations ?? []);
      const active = Math.min(model.slashIndex, Math.max(0, rows.length - 1));

      const hasNone = model.draft === "/" && customizations !== null && rows.length === 0;

      // A file dropped anywhere on the page goes to the message box, and the page says so (`dropHint`).
      const page = h.section
        .class("page new-chat")
        .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
        .on("dragenter", NewChatMessage.DraggedOver({ over: true }))
        .on("dragleave", NewChatMessage.DraggedOver({ over: false }))
        .on("drop", ({ files }) => NewChatMessage.AddedFiles({ files }))
        .onMount(FilesNear().pipe(Mount.map((here) => NewChatMessage.DraggedFiles({ here }))));

      return page.children(
        dropHint(h, model),
        model.onboarding === "seen"
          ? setupCard(h, {
              credentials: AsyncResult.getOrElse(h.queries.credentials, () => null),
              projects: AsyncResult.getOrElse(h.queries.projects, () => null),
              github: AsyncResult.getOrElse(h.queries.github, () => null),
              linear: AsyncResult.getOrElse(h.queries.linear, () => null),
              cloudflare: AsyncResult.getOrElse(h.queries.cloudflare, () => null),
              preferences: AsyncResult.getOrElse(h.queries.preferences, () => null),
              member: AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null,
            })
          : null,
        h.div.class("new-chat-mark").children(mark(h, 52)),
        // An empty line of the same height until the name is known, so the name never pops in.
        h.h1
          .class("new-chat-title")
          .children(
            AsyncResult.isInitial(h.queries.me)
              ? "\u00a0"
              : greeting(
                  model.openedAt,
                  AsyncResult.getOrElse(h.queries.me, () => null)?.member.name ?? "",
                ),
          ),
        h.form
          .class("new-chat-form")
          .on("submit", submit, { preventDefault: true })
          .children(
            h.div.class("composer").children(
              hasNone && !model.slashClosed
                ? h.p
                    .class("slash-none")
                    .children(
                      "You have no skills or commands yet. Add them in ",
                      h.a.attr("href", AppRoute.Plugins.href()).children("Plugins"),
                      ".",
                    )
                : null,
              rows.length === 0
                ? null
                : slashMenu(h, rows, active, (item) => NewChatMessage.PickedSlash({ item })),
              stagedFiles(h, "", model.files, (file) => NewChatMessage.RemovedFile({ file })),
              h.div.class("composer-row").children(
                PlusMenu(h, {
                  key: "plus",
                  props: { projectId: null, threadId: null, shell: false },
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
                    (pasted) => {
                      const files = filesOfPaste(pasted, model.draft, model.files);

                      return files.length > 0 ? NewChatMessage.AddedFiles({ files }) : undefined;
                    },
                    { preventDefault: true },
                  )
                  .on(
                    "keydown",
                    ({ key, shift, composing }) => {
                      const row = rows[active];

                      if (row !== undefined && !composing) {
                        if (key === "ArrowDown") return NewChatMessage.MovedSlash({ delta: 1 });

                        if (key === "ArrowUp") return NewChatMessage.MovedSlash({ delta: -1 });

                        if (key === "Escape") return NewChatMessage.ClosedSlash();

                        if ((key === "Enter" && !shift) || key === "Tab")
                          return NewChatMessage.PickedSlash({ item: row.item });
                      }

                      return key === "Enter" && !shift && !composing ? submit : undefined;
                    },
                    { preventDefault: true },
                  ),
                !AsyncResult.isInitial(h.queries.credentials) &&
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
              AsyncResult.isInitial(h.queries.credentials) ||
                AsyncResult.isInitial(h.queries.modelSettings)
                ? null
                : current === ""
                  ? h.a
                      .class("model-picker")
                      .attr("href", AppRoute.Models.href())
                      .children(h.span.class("model-picker-model").children("Connect a model"))
                  : ModelMenu(h, {
                      key: "new-chat-model",
                      props: {
                        options,
                        current,
                        note: "New chats start on this model. Change the list in Settings > Models.",
                        ariaLabel: "Model for this chat",
                        effort,
                      },
                      onEmit: {
                        Picked: ({ value }) => NewChatMessage.PickedModel({ value }),
                        PickedEffort: ({ effort: picked }) =>
                          NewChatMessage.PickedEffort({ effort: picked }),
                      },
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
      ListCustomizations.layer,
      GetModelSettings.layer,
      GetControls.layer,
      ListModelEfforts.layer,
      ListProjects.layer,
      GetGitHub.layer,
      GetLinear.layer,
      GetCloudflare.layer,
      GetPreferences.layer,
      GetMe.layer,
    ]),
  );

/** On Home, after the welcome flow was opened: what is next, until all is done or it is closed. */
const setupCard = (h: Html.H<typeof NewChatMessage.Type>, facts: SetupFacts) => {
  // A card that changes its mind as answers arrive is noise.
  if (facts.credentials === null || facts.projects === null || facts.member === null) return null;

  const done = doneSteps(facts);
  const steps = [...FIRST_STEPS, ...laterStepsFor(facts.member.role)];
  const next = steps.find((step) => !done.has(step));

  if (next === undefined) return null;

  const first = FIRST_STEPS.includes(next);

  if (!first && Object.values(facts).includes(null)) return null;

  const count = doneCount(steps, done);

  return h.div.class("setup-card").children(
    h.span
      .class("setup-card-ring")
      .attr("aria-hidden", "true")
      .attr("style", `--setup-done: ${count / steps.length}`),
    h.div
      .class("setup-card-text")
      .children(
        h.span
          .class("setup-card-title")
          .children(first ? "Finish setting up Farstep" : "Get more from Farstep"),
        h.span.class("setup-card-meta").children(`Next: ${stepNext[next]}`),
      ),
    h.button
      .class("button button-small", !done.has("model") && "button-primary")
      .attr("type", "button")
      .on("click", NewChatMessage.OpenedSetup({ step: next }))
      .children("Continue"),
    h.button
      .class("icon-button")
      .attr("type", "button")
      .attr("aria-label", "Hide setup")
      .on("click", NewChatMessage.ClosedSetupCard())
      .children(icon(h, "close", 15)),
  );
};

/** What a step gives, for the card on Home. */
const stepNext = {
  model: "connect a model, so chats can answer",
  account: "add a passkey, so you can sign in again",
  chat: "send your first message",
  tools: "connect GitHub or Linear, so agents can open pull requests",
  deploys: "choose where your projects go live",
  you: "tell agents how you like to work",
} as const satisfies Record<SetupStep, string>;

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
    effort: Schema.NullOr(Effort),
    sent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: ChatMessage,
})
  .make({
    init: ($) => {
      const held = takeChat($.props.projectId);

      const pending =
        held === null ? null : { text: held.text, files: held.files, requestId: held.requestId };

      const choice = held?.choice ?? "";

      const model = {
        pending,
        threadId: null,
        choice,
        modelSet: choiceOf(choice) === null,
        effort: held?.effort ?? null,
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
                $.model.effort,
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
            : nextStep($.props.projectId, threadId, choice, $.model.effort, modelSet, pending),
        );
      },
    },
    view: (h, model) => {
      if (model.pending === null)
        return ProjectPage(h, {
          key: `c-${h.props.projectId}`,
          props: { projectId: h.props.projectId, split: null, chat: true },
        });

      if (model.threadId === null || model.error !== null)
        return pendingThread(
          h,
          model.pending,
          model.error === null ? null : { reason: model.error, retry: ChatMessage.ClickedRetry() },
        );

      return ThreadPage(h, {
        fallback: untilLoaded(h),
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

const setModel = (projectId: string, model: ModelChoice, effort: Effort | null) =>
  UpdateProject.make({
    projectId: ProjectId.make(projectId),
    model,
    orchestratorEffort: effort ?? undefined,
  }).pipe(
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
  effort: Effort | null,
  modelSet: boolean,
  pending: PendingMessage,
) => {
  const model = choiceOf(choice);

  return model === null || modelSet
    ? sendFirst(projectId, ThreadId.make(threadId), pending)
    : setModel(projectId, model, effort);
};

const sendFirst = (projectId: string, threadId: ThreadId, pending: PendingMessage) =>
  SendWithFiles.make({
    projectId,
    threadId,
    text: pending.text,
    files: pending.files,
    requestId: pending.requestId,
  }).pipe(
    Command.map((result) => {
      if (!result.ok)
        return ChatMessage.Failed({ reason: result.error ?? "The message could not be sent." });

      sentChat(projectId);

      return ChatMessage.Sent();
    }),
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
        AsyncResult.match(lastGood(h.queries.projects), {
          onInitial: () => h.p.class("muted").children("Loading"),
          onFailure: (failure) => loadFailed(h, failure, "Your projects did not load"),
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
                        h.h3.children(
                          h.span
                            .class("project-icon", `hue-${hueOf(project)}`)
                            .children(icon(h, iconOf(project))),
                          project.name,
                        ),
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

/* ---------- Project: its orchestrator thread ---------- */

const ProjectMessage = UiSchema.TaggedEnum({
  ShowedPanel: {},
  DeletedThread: { threadId: Schema.String },
});

const ProjectEvents = UiSchema.TaggedEnum({
  /** The side panel takes its place back from the thread beside the chat. */
  Panel: {},
  Deleted: { threadId: Schema.String },
});

const projectChat = (
  h: Html.H<typeof ProjectMessage.Type>,
  project: Project,
  split: string | null,
) =>
  ThreadPage(h, {
    fallback: untilLoaded(h),
    key: project.orchestratorId,
    props: { projectId: project.id, threadId: ThreadId.make(project.orchestratorId), split },
    onEmit: {
      Panel: () => ProjectMessage.ShowedPanel(),
      Deleted: ({ threadId }) => ProjectMessage.DeletedThread({ threadId }),
    },
  });

export const ProjectPage = Html.component({
  name: "ProjectPage",
  props: Schema.Struct({
    projectId: Schema.String,
    /** The thread that stands beside the chat. */
    split: Schema.NullOr(Schema.String),
    /** The address is that of a chat, for the words while nothing else tells it. */
    chat: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: ProjectMessage,
  events: ProjectEvents,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    // The sidebar has these already: a project that opens for the first time shows its chat at once.
    projects: { query: ListProjects, args: () => ({}) },
  },
})
  .make({
    init: () => ({}),
    update: {
      ShowedPanel: ($) => $.emit(ProjectEvents.Panel()),
      DeletedThread: ($, { threadId }) => $.emit(ProjectEvents.Deleted({ threadId })),
    },
    view: (h) =>
      AsyncResult.match(lastGood(h.queries.project), {
        onInitial: () => {
          const listed = AsyncResult.getOrElse(
            h.queries.projects,
            (): ReadonlyArray<Project> => [],
          ).find((project) => project.id === h.props.projectId);

          return listed === undefined
            ? h.div.class("thread-loading").children("Loading project")
            : projectChat(h, listed, h.props.split);
        },
        onFailure: (failure) => {
          const gone = h.props.chat ? CHAT_GONE : PROJECT_GONE;
          const title = h.props.chat ? "This chat did not load" : "This project did not load";

          return failedScreen(h, failureOf(failure, title, gone), gone.way);
        },
        onSuccess: ({ value }) => projectChat(h, value, h.props.split),
      }),
  })
  .pipe(Component.provide([GetProject.layer, ListProjects.layer]));
