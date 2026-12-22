import { type Credential, EMPTY_MODEL_SETTINGS } from "@farstep/contract/Credential";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  doneCount,
  doneSteps,
  MarkOnboarding,
  REQUIRED_STEPS,
  SetupStep,
  starterPrompts,
  stepsFor,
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
import { icon } from "../ui/Icons.ts";
import { CloudflareSection } from "./Cloudflare.ts";
import { CredentialsPage } from "./Credentials.ts";
import { IntegrationsPage } from "./Integrations.ts";
import { newChatOptions, readNewChatModel } from "./Pages.ts";
import { PreferencesPage } from "./Preferences.ts";

const Navigation = Router.navigable(AppRoute);

const Message = UiSchema.TaggedEnum({
  PickedStep: { step: SetupStep },
  ClickedSkipAll: {},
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
  tools: "Connect GitHub and Linear",
  deploys: "Choose where projects deploy",
  you: "Tell agents about you",
  chat: "Start your first chat",
} as const satisfies Record<SetupStep, string>;

const stepSub = {
  model:
    "Sign in with a subscription you already pay for, or add an API key. Agents need at least one model.",
  tools:
    "Optional. Agents open pull requests, answer reviews and pick up Linear issues once these are connected. You can do this later in Settings > Integrations.",
  deploys:
    "Optional. Connect the Cloudflare account that your projects go live on. It can be the account that runs Farstep, or another one.",
  you: "Optional. A few lines about you and how you like answers. They go into every chat and thread.",
  chat: "Ask anything. A chat can search the web, write and run code, and make pages you can share.",
} as const satisfies Record<SetupStep, string>;

const next = (steps: ReadonlyArray<SetupStep>, step: SetupStep, by: number): SetupStep =>
  steps[Math.min(Math.max(steps.indexOf(step) + by, 0), steps.length - 1)] ?? step;

const rail = (
  h: H,
  steps: ReadonlyArray<SetupStep>,
  current: SetupStep,
  done: ReadonlySet<SetupStep>,
) =>
  h.ol.class("welcome-steps").children(
    steps.map((step, index) =>
      h.li.key(step).children(
        h.button
          .class("welcome-step", step === current && "current", done.has(step) && "done")
          .attr("type", "button")
          .attr("aria-current", step === current ? "step" : undefined)
          .on("click", Message.PickedStep({ step }))
          .children(
            h.span
              .class("welcome-step-mark")
              .attr("aria-hidden", "true")
              .children(done.has(step) ? icon(h, "check", 13, 2.4) : String(index + 1)),
            h.span
              .class("welcome-step-text")
              .children(
                h.span.class("welcome-step-name").children(stepTitle[step]),
                !REQUIRED_STEPS.has(step) && step !== "chat"
                  ? h.span.class("welcome-step-meta").children("Optional")
                  : null,
              ),
          ),
      ),
    ),
  );

/**
 * The welcome flow for a new deployment: connect a model, then GitHub and
 * Linear, then the Cloudflare account for deploys, then preferences, then a first chat. Each step embeds the settings
 * page it stands for, so what is set here is what Settings shows.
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
      $.set({ step: "model", draft: "" }).run(
        MarkOnboarding.make({ mark: "seen" }).pipe(Command.asNoop),
      ),
    update: {
      PickedStep: ($, { step }) => $.evolve({ step }),
      ClickedSkipAll: ($) =>
        $.run(
          MarkOnboarding.make({ mark: "done" }).pipe(Command.asNoop),
          Navigation.Home.push().pipe(Command.map(() => Message.Navigated())),
        ),
      ChangedDraft: ($, { text }) => $.evolve({ draft: text }),
      PickedStarter: ($, { text }) => $.evolve({ draft: text }),
      /** As on Home: open the chat's page at once; that page makes the chat and sends. */
      SubmittedDraft: ($, { choice }) => {
        const text = $.model.draft.trim();

        if (text === "") return $.model;

        const projectId = newProjectId();

        holdChat(projectId, { text, files: [], choice });

        return $.evolve({ draft: "" }).run(
          MarkOnboarding.make({ mark: "done" }).pipe(Command.asNoop),
          Navigation.Chat.push({ params: { projectId } }).pipe(
            Command.map(() => Message.Navigated()),
          ),
        );
      },
      Navigated: ($) => $.model,
    },
    view: (h, model) => {
      const credentials = AsyncResult.getOrElse(h.queries.credentials, () => null);

      const github = AsyncResult.getOrElse(h.queries.github, () => null);

      const done = doneSteps({
        credentials,
        github,
        linear: AsyncResult.getOrElse(h.queries.linear, () => null),
        cloudflare: AsyncResult.getOrElse(h.queries.cloudflare, () => null),
        preferences: AsyncResult.getOrElse(h.queries.preferences, () => null),
        projects: AsyncResult.getOrElse(h.queries.projects, () => null),
      });

      const hasModel = done.has("model");

      const steps = stepsFor(AsyncResult.getOrElse(h.queries.me, () => null)?.member.role ?? null);

      // A member never lands on the admin-only step, even from an old link.
      const step = steps.includes(model.step) ? model.step : (steps[0] ?? model.step);

      const body = (() => {
        switch (step) {
          case "model":
            return CredentialsPage(h, { key: "welcome-credentials" });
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
              choice: firstChatChoice(
                credentials ?? [],
                AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
              ),
            });
        }
      })();

      const last = step === steps[steps.length - 1];

      return h.section.class("page welcome").children(
        h.div.class("welcome-head").children(
          h.div.children(
            h.p.class("welcome-kicker").children("Welcome to Farstep"),
            h.h1.class("page-title").children("Let's get you set up"),
            h.p
              .class("page-sub")
              .children(
                `${doneCount(steps, done)} of ${steps.length} done. Every step can be changed later in Settings.`,
              ),
          ),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", Message.ClickedSkipAll())
            .children(hasModel ? "Finish later" : "Skip setup"),
        ),
        h.div.class("welcome-body").children(
          rail(h, steps, step, done),
          h.div.class("welcome-panel").children(
            h.div
              .class("welcome-panel-head")
              .children(
                h.h2.class("welcome-panel-title").children(stepTitle[step]),
                h.p.class("welcome-panel-sub").children(stepSub[step]),
              ),
            h.div.class("welcome-embed").children(body),
            last
              ? null
              : h.div.class("welcome-nav").children(
                  step === steps[0]
                    ? h.span.class("spacer")
                    : h.button
                        .class("button button-quiet")
                        .attr("type", "button")
                        .on("click", Message.PickedStep({ step: next(steps, step, -1) }))
                        .children("Back"),
                  h.span.class("spacer"),
                  h.button
                    .class(
                      "button",
                      (done.has(step) || !REQUIRED_STEPS.has(step)) && "button-primary",
                    )
                    .attr("type", "button")
                    .on("click", Message.PickedStep({ step: next(steps, step, 1) }))
                    .children(
                      done.has(step) ? "Continue" : "Skip for now",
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
const firstChatChoice = (
  credentials: ReadonlyArray<Credential>,
  settings: typeof EMPTY_MODEL_SETTINGS,
) => {
  const options = newChatOptions(credentials, settings);
  const saved = readNewChatModel();

  return (options.find((option) => option.value === saved) ?? options[0])?.value ?? "";
};

const firstChat = (
  h: H,
  {
    draft,
    hasModel,
    github,
    credentials,
    choice,
  }: {
    readonly draft: string;
    readonly hasModel: boolean;
    readonly github: boolean;
    readonly credentials: ReadonlyArray<Credential> | null;
    readonly choice: string;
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
            .children(
              choice === ""
                ? "Starts on your default model"
                : `Starts on ${choice.split("|")[1] ?? "your default model"}`,
            ),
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
