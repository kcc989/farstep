import { type Credential, EMPTY_MODEL_SETTINGS } from "@farstep/contract/Credential";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { isLoading } from "../client/Loading.ts";
import {
  doneCount,
  doneSteps,
  FIRST_STEPS,
  keepFirstMessage,
  keepStep,
  laterStepsFor,
  type LaterStep,
  MarkOnboarding,
  readFirstMessage,
  readStep,
  SetupStep,
  starterPrompts,
} from "../client/Onboarding.ts";
import { holdChat, newProjectId } from "../client/PendingChat.ts";
import {
  GetCloudflare,
  GetGitHub,
  GetMe,
  GetLinear,
  GetModelSettings,
  GetPreferences,
  ListCredentials,
  ListProjects,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName } from "../ui/Icons.ts";
import { modelName } from "../ui/View.ts";
import { SignInStep } from "./Account.ts";
import { CloudflareSection } from "./Cloudflare.ts";
import { CredentialsPage } from "./Credentials.ts";
import { IntegrationsPage } from "./Integrations.ts";
import { choiceOf, newChatOptions, readNewChatModel } from "./Pages.ts";
import { PreferencesPage } from "./Preferences.ts";

const Navigation = Router.navigable(AppRoute);

const Message = UiSchema.TaggedEnum({
  PickedStep: { step: SetupStep },
  ClickedLeave: {},
  ChangedDraft: { text: Schema.String },
  PickedStarter: { text: Schema.String },
  /** choice is the model as "credentialId|model", as on Home, or "" when there is none. */
  SubmittedDraft: { choice: Schema.String },
  Navigated: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const stepTitle = {
  model: "Connect a model",
  account: "Save your sign-in",
  tools: "Connect GitHub and Linear",
  deploys: "Choose where projects deploy",
  you: "Tell agents about you",
  chat: "Start your first chat",
} as const satisfies Record<SetupStep, string>;

const stepSub = {
  model:
    "This is what answers you. Sign in with a plan you already pay for, or add an API key. One is enough, and you can add more later.",
  account:
    "Only this browser is signed in now. With a passkey you can sign in again, here and on your other devices.",
  tools:
    "With GitHub, agents open pull requests and answer reviews. With Linear, they pick up issues.",
  deploys:
    "Connect the Cloudflare account that your projects go live on. It can be the account that runs Farstep, or another one.",
  you: "A few lines about you and how you like answers. They go into every chat and thread.",
  chat: "Ask anything. A chat can search the web, write and run code, and make artifacts you can share.",
} as const satisfies Record<SetupStep, string>;

const row = (
  h: H,
  step: SetupStep,
  mark: string,
  glyph: IconName | null,
  current: SetupStep,
  done: boolean,
) =>
  h.li.key(step).children(
    h.button
      .class("welcome-step", step === current && "current", done && "done")
      .attr("type", "button")
      .attr("aria-current", step === current ? "step" : undefined)
      .attr("aria-label", `${stepTitle[step]}${done ? ", done" : ""}`)
      .on("click", Message.PickedStep({ step }))
      .children(
        h.span
          .class("welcome-step-mark")
          .attr("aria-hidden", "true")
          .children(done ? icon(h, "check", 13, 2.4) : glyph === null ? mark : icon(h, glyph, 12)),
        h.span.class("welcome-step-text").children(stepTitle[step]),
      ),
  );

const laterIcon = {
  tools: "plug",
  deploys: "cloud",
  you: "person",
} as const satisfies Record<LaterStep, IconName>;

/** The three steps to a first answer, then what can wait. */
const rail = (
  h: H,
  later: ReadonlyArray<LaterStep>,
  current: SetupStep,
  done: ReadonlySet<SetupStep>,
) =>
  h.div
    .class("welcome-rail")
    .children(
      h.ol
        .class("welcome-steps")
        .children(
          FIRST_STEPS.map((step, index) =>
            row(h, step, String(index + 1), null, current, done.has(step)),
          ),
        ),
      h.p.class("welcome-later").children("When you have time"),
      h.ul
        .class("welcome-steps")
        .children(later.map((step) => row(h, step, "", laterIcon[step], current, done.has(step)))),
    );

/**
 * The welcome flow for a new deployment: connect a model, save the sign-in, start a first chat.
 * GitHub and Linear, the account for deploys and preferences are beside it, for later. The steps
 * embed the settings page they stand for, so what is set here is what Settings shows.
 */
export const WelcomePage = Html.component({
  name: "WelcomePage",
  model: Schema.Struct({
    step: SetupStep,
    draft: Schema.String,
  }),
  message: Message,
  queries: {
    credentials: { query: ListCredentials, args: () => ({}) },
    github: { query: GetGitHub, args: () => ({}) },
    linear: { query: GetLinear, args: () => ({}) },
    cloudflare: { query: GetCloudflare, args: () => ({}) },
    preferences: { query: GetPreferences, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
  },
})
  .make({
    init: ($) =>
      $.set({ step: readStep(), draft: readFirstMessage() }).run(
        MarkOnboarding.make({ mark: "seen" }).pipe(Command.asNoop),
      ),
    update: {
      PickedStep: ($, { step }) => {
        keepStep(step);

        return $.evolve({ step });
      },
      // Home keeps a card with what is next, which the person can close.
      ClickedLeave: ($) =>
        $.run(Navigation.Home.push().pipe(Command.map(() => Message.Navigated()))),
      ChangedDraft: ($, { text }) => $.evolve({ draft: text }),
      PickedStarter: ($, { text }) => $.evolve({ draft: text }),
      /** As on Home: open the chat's page at once; that page makes the chat and sends. */
      SubmittedDraft: ($, { choice }) => {
        const text = $.model.draft.trim();

        if (text === "") return $.model;

        const projectId = newProjectId();

        holdChat(projectId, { text, files: [], choice });

        keepFirstMessage("");

        return $.evolve({ draft: "" }).run(
          Navigation.Chat.push({ params: { projectId } }).pipe(
            Command.map(() => Message.Navigated()),
          ),
        );
      },
      Navigated: ($) => $.model,
    },
    view: (h, model) => {
      // Before these answers, a step that is done looks as if it was not.
      if (
        isLoading(
          h.queries.credentials,
          h.queries.me,
          h.queries.projects,
          h.queries.preferences,
          h.queries.github,
        )
      )
        return h.section
          .class("page welcome")
          .children(h.p.class("page-loading").children("Loading"));

      const credentials = AsyncResult.getOrElse(h.queries.credentials, () => null);

      const github = AsyncResult.getOrElse(h.queries.github, () => null);

      const member = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;

      const done = doneSteps({
        credentials,
        github,
        linear: AsyncResult.getOrElse(h.queries.linear, () => null),
        cloudflare: AsyncResult.getOrElse(h.queries.cloudflare, () => null),
        preferences: AsyncResult.getOrElse(h.queries.preferences, () => null),
        projects: AsyncResult.getOrElse(h.queries.projects, () => null),
        member,
      });

      const hasModel = done.has("model");
      const later = laterStepsFor(member?.role ?? null);
      const isLater = !FIRST_STEPS.includes(model.step);

      // A member never lands on an admin-only step, even from an old link.
      const step = isLater && !later.some((one) => one === model.step) ? "you" : model.step;
      const path = isLater ? later : FIRST_STEPS;
      const before = path[path.findIndex((one) => one === step) - 1];
      const after = path[path.findIndex((one) => one === step) + 1];

      const body = (() => {
        switch (step) {
          case "model":
            return CredentialsPage(h, { key: "welcome-credentials" });
          case "account":
            return SignInStep(h, { key: "welcome-account" });
          case "tools":
            return IntegrationsPage(h, {
              key: "welcome-integrations",
              props: { welcome: true },
            });
          case "deploys":
            return CloudflareSection(h, { key: "welcome-cloudflare" });
          case "you":
            return PreferencesPage(h, { key: "welcome-preferences" });
          case "chat":
            return firstChat(h, {
              draft: model.draft,
              hasModel,
              github: github?.app != null,
              credentials,
              model: firstChatModel(
                credentials ?? [],
                AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
              ),
            });
        }
      })();

      return h.section.class("page welcome").children(
        h.div.class("welcome-head").children(
          h.div.children(
            h.h1.class("page-title").children("Welcome to Farstep"),
            h.p
              .class("page-sub")
              .children(
                doneCount(FIRST_STEPS, done) === FIRST_STEPS.length
                  ? "You are set up. The rest can wait, and all of it is in Settings too."
                  : "Three short steps to your first answer. You can change all of it later in Settings.",
              ),
          ),
          // The person who moves from another Farstep has one thing to do, and it is not here.
          member?.role === "admin"
            ? h.a
                .class("button button-quiet")
                .attr("href", AppRoute.General.href())
                .children("Restore from a backup")
            : null,
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", Message.ClickedLeave())
            .children("Finish later"),
        ),
        h.div.class("welcome-body").children(
          rail(h, later, step, done),
          h.div.class("welcome-panel").children(
            h.div
              .class("welcome-panel-head")
              .children(
                h.h2.class("welcome-panel-title").children(stepTitle[step]),
                h.p.class("welcome-panel-sub").children(stepSub[step]),
                step === "model" && !hasModel && model.draft.trim() !== ""
                  ? h.p
                      .class("welcome-panel-sub")
                      .children("Your message is kept. You send it in step 3.")
                  : null,
              ),
            h.div.class("welcome-embed").children(body),
            step === "chat"
              ? null
              : h.div.class("welcome-nav").children(
                  before === undefined
                    ? null
                    : h.button
                        .class("button button-quiet")
                        .attr("type", "button")
                        .on("click", Message.PickedStep({ step: before }))
                        .children("Back"),
                  h.span.class("spacer"),
                  h.button
                    .class("button", done.has(step) && "button-primary")
                    .attr("type", "button")
                    .on(
                      "click",
                      after === undefined
                        ? Message.ClickedLeave()
                        : Message.PickedStep({ step: after }),
                    )
                    .children(
                      after === undefined
                        ? "Go to Farstep"
                        : done.has(step)
                          ? "Continue"
                          : "Skip for now",
                      icon(h, "arrowRight", 14),
                    ),
                ),
          ),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListCredentials.layer,
      GetGitHub.layer,
      GetLinear.layer,
      GetCloudflare.layer,
      GetPreferences.layer,
      ListProjects.layer,
      GetModelSettings.layer,
      GetMe.layer,
    ]),
  );

/** The model Home would start a chat on: the last pick on this device, else the first one. */
const firstChatModel = (
  credentials: ReadonlyArray<Credential>,
  settings: typeof EMPTY_MODEL_SETTINGS,
) => {
  const { current } = newChatOptions(credentials, settings, readNewChatModel());
  const picked = choiceOf(current);

  return { choice: current, name: picked === null ? "" : modelName(picked.model) };
};

const firstChat = (
  h: H,
  {
    draft,
    hasModel,
    github,
    credentials,
    model: { choice, name },
  }: {
    readonly draft: string;
    readonly hasModel: boolean;
    readonly github: boolean;
    readonly credentials: ReadonlyArray<Credential> | null;
    readonly model: { readonly choice: string; readonly name: string };
  },
) => {
  if (!hasModel)
    return h.div.class("welcome-blocked").children(
      h.p.children(
        credentials === null
          ? "Checking your models…"
          : "Connect a model first: chats need one to answer.",
      ),
      credentials === null
        ? null
        : h.button
            .class("button button-primary")
            .attr("type", "button")
            .on("click", Message.PickedStep({ step: "model" }))
            .children("Connect a model"),
    );

  return h.div.class("welcome-chat").children(
    h.div.class("welcome-starters").children(
      starterPrompts(github).map((text) =>
        h.button
          .key(text)
          .class("welcome-starter", draft === text && "picked")
          .attr("type", "button")
          .on("click", Message.PickedStarter({ text }))
          .children(text),
      ),
    ),
    h.form
      .class("composer welcome-composer")
      .on("submit", Message.SubmittedDraft({ choice }), { preventDefault: true })
      .children(
        h.textarea
          .class("composer-input")
          .attr("rows", "3")
          .attr("placeholder", "Or write your own first message")
          .attr("aria-label", "First message")
          .value(draft)
          .on("input", ({ value: text }) => Message.ChangedDraft({ text }))
          .on(
            "keydown",
            ({ key, shift, composing }) =>
              key === "Enter" && !shift && !composing
                ? Message.SubmittedDraft({ choice })
                : undefined,
            { preventDefault: true },
          ),
        h.div.class("composer-row").children(
          h.span
            .class("composer-hint")
            .children(name === "" ? "Starts on your default model" : `Starts on ${name}`),
          h.span.class("spacer"),
          h.button
            .class("send-button")
            .attr("type", "submit")
            .attr("aria-label", "Start chat")
            .disabled(draft.trim() === "")
            .children(icon(h, "arrowUp", 16, 2.4)),
        ),
      ),
    h.p
      .class("welcome-alt")
      .children(
        "Working on code? ",
        h.a.attr("href", AppRoute.NewProject.href()).children("Make a project"),
        " for a repository: its threads work in their own containers and open pull requests.",
      ),
  );
};
