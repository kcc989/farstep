import { type Automation, describeTrigger, Trigger } from "@farstep/contract/Automation";
import { type Controls, type ControlsPatch } from "@farstep/contract/Controls";
import { Invalid } from "@farstep/contract/Errors";
import { AutomationId, ProjectId } from "@farstep/contract/Ids";
import { DEFAULT_THREAD_LIMIT } from "@farstep/contract/Project";
import { isVerifier, type ReviewAgent } from "@farstep/contract/ReviewAgent";
import { nextRuns } from "@farstep/contract/Schedule";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { isLoading } from "../client/Loading.ts";
import {
  GetCloudflare,
  GetControls,
  GetErrorAddress,
  ListAutomations,
  ListReviewAgents,
  SaveReviewAgent,
  SetAutomationEnabled,
  SetControls,
  UpdateProject,
} from "../client/Rpc.ts";
import { toggle } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";
import { controlFacts } from "./Controls.ts";
import { CHECK_CONNECTION, failedBox, lastGood } from "./LoadFailed.ts";

/**
 * What a person said in the chat that still holds in a project, besides its merges (Merging.ts).
 * There is nothing to set here: a part shows only while it differs from a new project, and has one
 * button to end it. So a person always sees what works for them, and can stop it without an agent.
 */

/** Where services send errors, or people send feedback. */
const AddressKind = Schema.Literals(["errors", "feedback"]);

const Message = UiSchema.TaggedEnum({
  SetReviewer: { id: Schema.String, on: Schema.Boolean },
  SetAutomation: { id: Schema.String, on: Schema.Boolean },
  ClickedAddress: { kind: AddressKind },
  GotAddress: { url: Schema.String, kind: AddressKind },
  Copied: { kind: AddressKind },
  ClickedDeploysOff: {},
  ClickedUsualLimit: {},
  ClickedDefaults: {},
  Saved: { problem: Schema.NullOr(Schema.String) },
});

type H = Html.H<typeof Message.Type>;

const saved = Command.match({
  onSuccess: () => Message.Saved({ problem: null }),
  onFailure: (error: Error) =>
    Message.Saved({
      problem: error instanceof Invalid ? error.message : "Could not save. Try again.",
    }),
});

const CopyAddress = Command.make(
  "farstep/CopyErrorAddress",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

/** "Mon, Dec 21, 9:00 AM" in the automation's own time zone. */
const when = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(at);

/** What starts it, and how it stands. */
const automationText = (automation: Automation, now: number) => {
  const next = Trigger.match(automation.on, {
    Schedule: ({ cron, timeZone }) => {
      const [at] = nextRuns(cron, timeZone, now, 1);

      return at === undefined ? null : `Next ${when(at, timeZone)}`;
    },
    Event: () => null,
  });

  const since = automation.lastRunAt === null ? null : ago(automation.lastRunAt, now);

  const last =
    since === null
      ? null
      : `Last run ${automation.lastError === null ? "" : "failed "}${since === "now" ? "just now" : `${since} ago`}`;

  return [
    describeTrigger(automation.on),
    automation.file === undefined ? null : `From ${automation.file}`,
    automation.enabled ? next : null,
    last,
    automation.problem ?? (automation.file === undefined ? null : automation.lastError),
  ]
    .filter((part) => part !== null)
    .join(" · ");
};

/** Agents that run though a new project has them off, the Verifier when it is off, and all from files. */
const unusual = (agents: ReadonlyArray<ReviewAgent>) =>
  agents.filter((agent) => agent.file !== undefined || agent.enabled !== isVerifier(agent));

const agentText = ({ enabled, file, paths, problem }: ReviewAgent) => {
  const what =
    paths.length === 0 ? "Reviews every change." : `Reviews changes in ${paths.join(", ")}.`;

  if (file === undefined) return enabled ? what : "Off. No agent tries out your changes.";

  if (!enabled) return `Off. From ${file}.`;

  return problem === undefined
    ? `${what} From ${file}.`
    : `${file} cannot be used, so changes wait for you. ${problem}`;
};

const none = (record: Controls["skill"] | Controls["rules"]) =>
  Object.fromEntries(Object.keys(record ?? {}).map((key) => [key, null]));

const listensTo = (automation: Automation, event: string) =>
  Trigger.guards.Event(automation.on) && automation.on.event === event;

/** The ones that a person or an agent made, and one of Farstep's own when it is off. */
const madeHere = (automations: ReadonlyArray<Automation>) =>
  automations.filter(
    (automation) =>
      automation.by !== "farstep" ||
      !automation.enabled ||
      // It shows once people use it.
      (listensTo(automation, "feedback.received") && automation.lastRunAt !== null),
  );

/** Takes away each choice of the project's layer, so that the person's own settings hold. */
const cleared = (own: Controls): ControlsPatch => ({
  webSearch: null,
  goOn: null,
  skills: null,
  skill: none(own.skill),
  servers: none(own.servers),
  rules: none(own.rules),
});

const part = (h: H, title: string, ...rows: ReadonlyArray<ReturnType<typeof line>>) =>
  h.div
    .key(title)
    .class("setting")
    .children(h.h2.class("setting-title").children(title), ...rows);

const line = (
  h: H,
  row: { readonly key: string; readonly label: string | null; readonly text: string },
  ...controls: ReadonlyArray<View.Input<typeof Message.Type, never>>
) =>
  h.div
    .key(row.key)
    .class("setting-line")
    .children(
      h.div
        .class("in-force-text")
        .children(
          row.label === null ? null : h.span.class("setting-row-label").children(row.label),
          h.span.class("setting-sub").children(row.text),
        ),
      ...controls,
    );

export const InForce = Html.component({
  name: "InForce",
  props: Schema.Struct({
    projectId: Schema.String,
    deploys: Schema.Boolean,
    /** The limit on threads in words. Null: it is the usual one. */
    limit: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    problem: Schema.NullOr(Schema.String),
    copied: Schema.NullOr(AddressKind),
  }),
  message: Message,
  queries: {
    agents: {
      query: ListReviewAgents,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    automations: {
      query: ListAutomations,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    controls: {
      query: GetControls,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId), threadId: null }),
    },
    cloudflare: {
      query: GetCloudflare,
      args: ({ props }) => (props.deploys ? {} : undefined),
    },
  },
})
  .make({
    init: () => ({ problem: null, copied: null }),
    update: {
      SetReviewer: ($, { id, on }) => {
        const agent = AsyncResult.getOrElse(
          $.queries.agents,
          (): ReadonlyArray<ReviewAgent> => [],
        ).find((item) => item.id === id);

        return agent === undefined
          ? $.model
          : $.run(
              SaveReviewAgent.make({
                projectId: ProjectId.make($.props.projectId),
                agent: { ...agent, enabled: on },
              }).pipe(saved),
            );
      },
      SetAutomation: ($, { id, on }) =>
        $.run(
          SetAutomationEnabled.make({
            projectId: ProjectId.make($.props.projectId),
            automationId: AutomationId.make(id),
            enabled: on,
          }).pipe(saved),
        ),
      ClickedAddress: ($, { kind }) =>
        $.run(
          GetErrorAddress.make({
            projectId: ProjectId.make($.props.projectId),
            reset: false,
          }).pipe(
            Command.match({
              onSuccess: ({ url, feedbackUrl }) =>
                kind === "errors"
                  ? Message.GotAddress({ url, kind })
                  : feedbackUrl === undefined
                    ? Message.Saved({ problem: "Update Farstep to take feedback." })
                    : Message.GotAddress({ url: feedbackUrl, kind }),
              onFailure: () => Message.Saved({ problem: "Could not get the address." }),
            }),
          ),
        ),
      GotAddress: ($, { url, kind }) =>
        $.run(CopyAddress.make({ text: url }).pipe(Command.map(() => Message.Copied({ kind })))),
      Copied: ($, { kind }) => $.evolve({ copied: kind, problem: null }),
      ClickedDeploysOff: ($) =>
        $.run(
          UpdateProject.make({
            projectId: ProjectId.make($.props.projectId),
            deploys: false,
          }).pipe(saved),
        ),
      ClickedUsualLimit: ($) =>
        $.run(
          UpdateProject.make({
            projectId: ProjectId.make($.props.projectId),
            threadLimit: DEFAULT_THREAD_LIMIT,
          }).pipe(saved),
        ),
      ClickedDefaults: ($) => {
        const own = AsyncResult.getOrElse($.queries.controls, () => null)?.project ?? {};

        return $.run(
          SetControls.make({
            scope: "project",
            projectId: ProjectId.make($.props.projectId),
            threadId: null,
            patch: cleared(own),
          }).pipe(saved),
        );
      },
      Saved: ($, { problem }) => $.evolve({ problem }),
    },
    view: (h, model) => {
      const { cloudflare, ...lists } = h.queries;

      if (isLoading(...Object.values(lists), ...(h.props.deploys ? [cloudflare] : [])))
        return h.div.class("in-force");

      const now = Date.now();
      const agents = unusual(AsyncResult.getOrElse(h.queries.agents, () => []));

      const automations = madeHere(
        AsyncResult.getOrElse(h.queries.automations, () => null)?.automations ?? [],
      );

      const own = AsyncResult.getOrElse(h.queries.controls, () => null)?.project ?? {};
      const account = AsyncResult.getOrElse(h.queries.cloudflare, () => null)?.account ?? null;

      const failed =
        AsyncResult.isFailure(lastGood(h.queries.agents)) ||
        AsyncResult.isFailure(lastGood(h.queries.automations)) ||
        AsyncResult.isFailure(lastGood(h.queries.controls));

      const facts = controlFacts(own);

      const button = (label: string, message: typeof Message.Type, about?: string) =>
        h.button
          .class("button")
          .attr("type", "button")
          .attr("aria-label", about)
          .on("click", message)
          .children(label);

      return h.div.class("in-force").children(
        agents.length === 0
          ? null
          : part(
              h,
              "Reviews",
              ...agents.map((agent) =>
                line(
                  h,
                  {
                    key: agent.id,
                    label: agent.name,
                    text: agentText(agent),
                  },
                  button(
                    agent.enabled ? "Turn off" : "Turn on",
                    Message.SetReviewer({ id: agent.id, on: !agent.enabled }),
                    `Turn ${agent.enabled ? "off" : "on"} ${agent.name}`,
                  ),
                ),
              ),
            ),
        automations.length === 0
          ? null
          : part(
              h,
              "Automations",
              ...automations.map((automation) =>
                line(
                  h,
                  {
                    key: automation.id,
                    label: automation.title,
                    text: automationText(automation, now),
                  },
                  listensTo(automation, "production.error")
                    ? button(
                        model.copied === "errors" ? "Copied" : "Copy the address",
                        Message.ClickedAddress({ kind: "errors" }),
                        "Copy the secret address that your app sends errors to",
                      )
                    : listensTo(automation, "feedback.received") && automation.enabled
                      ? button(
                          model.copied === "feedback" ? "Copied" : "Copy the address",
                          Message.ClickedAddress({ kind: "feedback" }),
                          "Copy the address where people send feedback",
                        )
                      : null,
                  toggle(
                    h,
                    automation.title,
                    automation.enabled,
                    Message.SetAutomation({ id: automation.id, on: !automation.enabled }),
                  ),
                ),
              ),
            ),
        h.props.limit === null
          ? null
          : part(
              h,
              "Threads at the same time",
              line(
                h,
                { key: "limit", label: null, text: h.props.limit },
                button(`Use ${DEFAULT_THREAD_LIMIT}`, Message.ClickedUsualLimit()),
              ),
            ),
        !h.props.deploys
          ? null
          : part(
              h,
              "Deploys",
              line(
                h,
                {
                  key: "deploys",
                  label: null,
                  text: `Each change gets a preview, and each merge goes live${account === null ? ". No Cloudflare account is connected now." : ` in the Cloudflare account ${account.name}.`}`,
                },
                button("Turn off", Message.ClickedDeploysOff(), "Turn off deploys"),
              ),
            ),
        facts.length === 0
          ? null
          : part(
              h,
              "Tools",
              line(
                h,
                {
                  key: "tools",
                  label: null,
                  text: `Not as in your own settings. ${facts.join(". ")}.`,
                },
                button("Use my settings", Message.ClickedDefaults()),
              ),
            ),
        failed
          ? failedBox(h, { title: "Not all that holds here loaded", hint: CHECK_CONNECTION })
          : null,
        model.problem === null
          ? null
          : h.p.class("save-notice bad").attr("role", "alert").children(model.problem),
      );
    },
  })
  .pipe(
    Component.provide([
      GetCloudflare.layer,
      GetControls.layer,
      GetErrorAddress.layer,
      ListAutomations.layer,
      ListReviewAgents.layer,
      SaveReviewAgent.layer,
      SetAutomationEnabled.layer,
      SetControls.layer,
      UpdateProject.layer,
    ]),
  );
