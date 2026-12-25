import {
  CLOUDFLARE_TOKEN_URL,
  CloudflareAccount,
  CloudflareConnected,
} from "@farstep/contract/Cloudflare";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import {
  type Action,
  CI_FILE,
  DEPLOY_ACTION,
  type DeployPlan,
  type Pipeline,
} from "@farstep/contract/Checks";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ConnectCloudflare,
  DisconnectCloudflare,
  GetCloudflare,
  GetMe,
  GetProject,
  ListActions,
  ListDeployPlans,
  ListPipelines,
  StartDeployHelp,
  StartPipeline,
  UpdateProject,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import {
  type Children,
  serviceButton,
  serviceDialog,
  serviceLogo,
  settingsRow,
} from "../ui/Settings.ts";
import { whenOf } from "./Checks.ts";
import { PreviewKeys } from "./Preview.ts";
import { ago } from "../ui/View.ts";

/**
 * Deploys to Cloudflare. `CloudflareSection` connects the account of this Farstep
 * (welcome flow, Settings > Tools); `DeploysPage` is a project's section.
 */

const errorText = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

/* ---------- the account ---------- */

const Message = UiSchema.TaggedEnum({
  ChangedToken: { value: Schema.String },
  Submitted: {},
  PickedAccount: { id: Schema.String },
  GotAccounts: { accounts: Schema.Array(CloudflareAccount) },
  ClickedReplace: {},
  CancelledReplace: {},
  ClickedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: {},
  ClickedOpen: {},
  ClickedClose: {},
  Done: { error: Schema.NullOr(Schema.String) },
});

const connect = (token: string, accountId: string | null) =>
  ConnectCloudflare.make({ token: token.trim(), accountId }).pipe(
    Command.match({
      onSuccess: (answer) =>
        CloudflareConnected.match(answer, {
          Connected: () => Message.Done({ error: null }),
          PickAccount: ({ accounts }) => Message.GotAccounts({ accounts }),
        }),
      onFailure: (error) =>
        Message.Done({ error: errorText(error, "Could not check the token. Try again.") }),
    }),
  );

export const CloudflareSection = Html.component({
  name: "CloudflareSection",
  model: Schema.Struct({
    token: Schema.String,
    /** The accounts the token reaches, when there is more than one. */
    accounts: Schema.Array(CloudflareAccount),
    /** Showing the token form over a connected account. */
    replacing: Schema.Boolean,
    confirmRemove: Schema.Boolean,
    /** The Cloudflare window is open. */
    open: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { cloudflare: { query: GetCloudflare, args: () => ({}) } },
})
  .make({
    init: () => ({
      token: "",
      accounts: [],
      replacing: false,
      confirmRemove: false,
      open: false,
      notice: null,
    }),
    update: {
      ChangedToken: ($, { value }) => $.evolve({ token: value, accounts: [], notice: null }),
      Submitted: ($) =>
        $.model.token.trim() === ""
          ? $.evolve({ notice: "Paste the token first." })
          : $.evolve({ notice: null }).run(connect($.model.token, null)),
      PickedAccount: ($, { id }) => $.evolve({ notice: null }).run(connect($.model.token, id)),
      GotAccounts: ($, { accounts }) => $.evolve({ accounts }),
      ClickedReplace: ($) => $.evolve({ replacing: true, notice: null }),
      CancelledReplace: ($) =>
        $.evolve({ replacing: false, token: "", accounts: [], notice: null }),
      ClickedRemove: ($) => $.evolve({ confirmRemove: true }),
      CancelledRemove: ($) => $.evolve({ confirmRemove: false }),
      ConfirmedRemove: ($) =>
        $.evolve({ confirmRemove: false }).run(
          DisconnectCloudflare.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not disconnect the account." }),
            }),
          ),
        ),
      ClickedOpen: ($) => $.evolve({ open: true, notice: null }),
      ClickedClose: ($) =>
        $.evolve({ open: false, token: "", accounts: [], replacing: false, confirmRemove: false }),
      Done: ($, { error }) =>
        error === null
          ? $.evolve({ token: "", accounts: [], replacing: false, notice: null })
          : $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const busy = h.isRunning(ConnectCloudflare);

      const form = (replacing: boolean) =>
        h.form
          .class("github-form")
          .on("submit", Message.Submitted(), { preventDefault: true })
          .children(
            h.p
              .class("setting-sub")
              .children(
                "Cloudflare opens with the permissions filled in. Pick the account, create the token, then paste it here.",
              ),
            h.div.class("button-row").children(
              h.a
                .class("button")
                .attr("href", CLOUDFLARE_TOKEN_URL)
                .attr("target", "_blank")
                .attr("rel", "noreferrer")
                .children("Create a token on Cloudflare", icon(h, "external", 14)),
            ),
            h.label.class("field").children(
              h.span.class("field-label small").children("API token"),
              h.input
                .class("mono")
                .attr("type", "password")
                .attr("autocomplete", "off")
                .attr("aria-label", "Cloudflare API token")
                .value(model.token)
                .on("input", ({ value }) => Message.ChangedToken({ value })),
            ),
            model.accounts.length === 0
              ? h.div.class("button-row").children(
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(busy)
                    .children(busy ? "Checking" : "Connect"),
                  replacing
                    ? h.button
                        .class("button button-quiet")
                        .attr("type", "button")
                        .on("click", Message.CancelledReplace())
                        .children("Cancel")
                    : null,
                )
              : h.div.class("field").children(
                  h.span
                    .class("field-label small")
                    .children("This token reaches several accounts. Deploy to:"),
                  h.div.class("set-list").children(
                    model.accounts.map((account) =>
                      h.button
                        .key(account.id)
                        .class("set-row set-row-button")
                        .attr("type", "button")
                        .disabled(busy)
                        .on("click", Message.PickedAccount({ id: account.id }))
                        .children(
                          h.span.class("set-row-name").children(account.name),
                          icon(h, "chevronRight", 13, 2),
                        ),
                    ),
                  ),
                ),
          );

      const body = AsyncResult.match(h.queries.cloudflare, {
        onInitial: () => h.p.class("page-loading").children("Loading"),
        onFailure: () => h.p.class("bad").children("Could not load the Cloudflare account."),
        onSuccess: ({ value }) =>
          value.account === null
            ? form(false)
            : h.div
                .class("setting")
                .children(
                  h.div
                    .class("set-list")
                    .children(
                      h.div
                        .class("set-row")
                        .children(
                          h.span.class("set-row-name").children(value.account.name),
                          h.span
                            .class("set-row-meta")
                            .children(
                              value.connectedAt === null
                                ? "Set up by the installer"
                                : ago(value.connectedAt, Date.now()) === "now"
                                  ? "Connected just now"
                                  : `Connected ${ago(value.connectedAt, Date.now())} ago`,
                            ),
                        ),
                    ),
                  model.replacing
                    ? form(true)
                    : h.div
                        .class("button-row")
                        .children(
                          h.button
                            .class("button")
                            .attr("type", "button")
                            .on("click", Message.ClickedReplace())
                            .children("Change account"),
                          value.connectedAt === null
                            ? null
                            : model.confirmRemove
                              ? h.span
                                  .class("github-remove")
                                  .children(
                                    h.span.children("Stop deploys from this Farstep?"),
                                    h.button
                                      .class("button button-small button-danger")
                                      .attr("type", "button")
                                      .on("click", Message.ConfirmedRemove())
                                      .children("Disconnect"),
                                    h.button
                                      .class("button button-quiet button-small")
                                      .attr("type", "button")
                                      .on("click", Message.CancelledRemove())
                                      .children("Keep"),
                                  )
                              : h.button
                                  .class("button button-quiet")
                                  .attr("type", "button")
                                  .on("click", Message.ClickedRemove())
                                  .children("Disconnect"),
                        ),
                ),
      });

      const status = AsyncResult.getOrElse(h.queries.cloudflare, () => null);
      const account = status?.account ?? null;

      return h.div.class("st-item").children(
        settingsRow(
          h,
          {
            label: "Cloudflare",
            sub:
              account === null
                ? "Projects deploy to your own account."
                : `Projects deploy to ${account.name}.`,
            lead: serviceLogo(h, "cloudflare"),
          },
          status === null
            ? null
            : serviceButton(
                h,
                "Cloudflare",
                account === null ? "Connect" : "Manage",
                Message.ClickedOpen(),
              ),
        ),
        model.open
          ? serviceDialog(
              h,
              {
                service: "cloudflare",
                title: account === null ? "Connect Cloudflare" : "Cloudflare",
                progress: null,
                close: Message.ClickedClose(),
              },
              model.notice === null
                ? null
                : h.p.class("bad").attr("role", "alert").children(model.notice),
              body,
              h.p
                .class("st-note")
                .children(
                  "Agents never see the token. Farstep adds it only to a deploy, in projects where deploys are on. A token you paste also reads the cost on the Usage page, if it is for the account Farstep runs in.",
                ),
            )
          : null,
      );
    },
  })
  .pipe(
    Component.provide([GetCloudflare.layer, ConnectCloudflare.layer, DisconnectCloudflare.layer]),
  );

/* ---------- a project's deploys ---------- */

const isLive = (pipeline: Pipeline) => pipeline.state === "queued" || pipeline.state === "running";

const deployStep = (pipeline: Pipeline) => pipeline.steps.find((step) => step.kind === "deploy");

/** What the first deploy will use, before there is one. */
const FIRST = {
  actions: `Not deployed yet. ${CI_FILE} says how.`,
  script: "Not deployed yet. It has a deploy script.",
  wrangler: "Not deployed yet. It has a Wrangler file.",
  cf: "Not deployed yet. It has a Cloudflare config file.",
  none: "Nothing in it says how to deploy it yet.",
  elsewhere: "Its Git host runs its actions, so Farstep does not deploy it.",
  unknown: "Not deployed yet",
} as const satisfies Record<DeployPlan["how"], string>;

/** How the newest deploy stands, in a few words. */
const standing = (pipeline: Pipeline | undefined, how: DeployPlan["how"]) => {
  if (pipeline === undefined) return FIRST[how];

  if (isLive(pipeline)) return deployStep(pipeline) === undefined ? "Running checks" : "Deploying";

  const at = ago(pipeline.endedAt ?? pipeline.createdAt, Date.now());
  const when = at === "now" ? "just now" : `${at} ago`;

  if (deployStep(pipeline)?.state === "success") return `Deployed ${when}`;

  return pipeline.state === "cancelled" ? `Cancelled ${when}` : `Failed ${when}`;
};

const RowMessage = UiSchema.TaggedEnum({
  ClickedDeploy: {},
  ClickedHelp: {},
  Done: { error: Schema.NullOr(Schema.String) },
});

/**
 * One repository: how its last deploy went, where it is live, and Deploy. An agent can set up a
 * deploy that is missing, or correct one that failed.
 */
const DeployRow = Html.component({
  name: "DeployRow",
  props: Schema.Struct({
    projectId: Schema.String,
    repository: Schema.String,
    branch: Schema.String,
    ready: Schema.Boolean,
  }),
  model: Schema.Struct({ notice: Schema.NullOr(Schema.String) }),
  message: RowMessage,
  queries: {
    plans: {
      query: ListDeployPlans,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    actions: {
      query: ListActions,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        repository: props.repository,
      }),
    },
    pipelines: {
      query: ListPipelines,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        repository: props.repository,
      }),
    },
  },
})
  .make({
    init: () => ({ notice: null }),
    update: {
      ClickedDeploy: ($) =>
        $.evolve({ notice: null }).run(
          StartPipeline.make({
            projectId: ProjectId.make($.props.projectId),
            repository: $.props.repository,
            action: DEPLOY_ACTION.name,
          }).pipe(
            Command.match({
              onSuccess: () => RowMessage.Done({ error: null }),
              onFailure: (error) =>
                RowMessage.Done({ error: errorText(error, "The deploy did not start.") }),
            }),
          ),
        ),
      ClickedHelp: ($) =>
        $.evolve({ notice: null }).run(
          StartDeployHelp.make({
            projectId: ProjectId.make($.props.projectId),
            repository: $.props.repository,
          }).pipe(
            Command.match({
              onSuccess: () => RowMessage.Done({ error: null }),
              onFailure: (error) =>
                RowMessage.Done({ error: errorText(error, "No agent started. Try again.") }),
            }),
          ),
        ),
      Done: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const { projectId, repository, branch, ready } = h.props;

      const plan = AsyncResult.getOrElse(h.queries.plans, (): ReadonlyArray<DeployPlan> => []).find(
        (item) => item.repository === repository,
      );

      const how = plan?.how ?? "unknown";
      const threadId = plan?.helperId ?? null;

      const all = AsyncResult.getOrElse(h.queries.pipelines, (): ReadonlyArray<Pipeline> => []);

      // Checks alone are not a deploy: the default branch's pipelines that deployed, or had to.
      const deploys = all.filter(
        (item) =>
          item.branch === branch &&
          (deployStep(item) !== undefined ||
            (item.action === DEPLOY_ACTION.name && item.state !== "success")),
      );

      const actions = AsyncResult.getOrElse(h.queries.actions, (): ReadonlyArray<Action> => []);
      const action = actions.find((item) => item.name === DEPLOY_ACTION.name);
      const last = deploys[0];
      const failed = last !== undefined && !isLive(last) && last.state === "failure";
      const addresses = deploys.find((item) => item.addresses !== undefined)?.addresses ?? [];

      const help =
        how !== "none" && !failed
          ? null
          : threadId !== null
            ? h.a
                .class("button button-small")
                .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
                .children("See the agent's work")
            : h.button
                .class("button button-small")
                .attr("type", "button")
                .disabled(!ready || plan === undefined || h.isRunning(StartDeployHelp))
                .on("click", RowMessage.ClickedHelp())
                .children(how === "none" ? "Set it up with an agent" : "Correct it with an agent");

      return h.div.class("deploy-row").children(
        h.div.class("deploy-main").children(
          h.span.class("set-row-name").children(repository),
          h.span
            .class("deploy-state", failed && "danger")
            .children(
              AsyncResult.isInitial(h.queries.pipelines) || AsyncResult.isInitial(h.queries.plans)
                ? ""
                : standing(last, how),
            ),
          action === undefined || how === "none" || how === "elsewhere"
            ? null
            : h.span.class("deploy-state").children(whenOf(action)),
          addresses.map((address) =>
            h.a
              .key(address)
              .class("deploy-address")
              .attr("href", address)
              .attr("target", "_blank")
              .attr("rel", "noreferrer")
              .children(address.replace("https://", ""), icon(h, "external", 12)),
          ),
          model.notice === null
            ? null
            : h.span.class("bad").attr("role", "alert").children(model.notice),
          help === null ? null : h.div.class("deploy-help").children(help),
        ),
        how === "elsewhere" || (how === "none" && last === undefined)
          ? null
          : h.a
              .class("button button-quiet button-small")
              .attr("href", AppRoute.Checks.href({ params: { projectId, repository } }))
              .children("Logs"),
        // With nothing that says how, a deploy can only fail.
        how === "elsewhere" || how === "none"
          ? null
          : h.button
              .class("button button-small")
              .attr("type", "button")
              .attr("title", `Deploy the tip of ${branch}`)
              .disabled(
                !ready || h.isRunning(StartPipeline) || (last !== undefined && isLive(last)),
              )
              .on("click", RowMessage.ClickedDeploy())
              .children(failed ? "Try again" : "Deploy"),
      );
    },
  })
  .pipe(
    Component.provide([
      ListActions.layer,
      ListDeployPlans.layer,
      ListPipelines.layer,
      StartDeployHelp.layer,
      StartPipeline.layer,
    ]),
  );

/** One step of the setup: its number or a check, what it is, and what to do now. */
const setupStep = <Msg, R = never>(
  h: Html.H<Msg>,
  step: {
    readonly number: number;
    readonly title: string;
    readonly sub: string;
    readonly state: "done" | "now" | "later";
  },
  ...children: Children<Msg, R>
) =>
  h.li
    .key(String(step.number))
    .class("deploy-step", step.state)
    .attr("aria-current", step.state === "now" ? "step" : undefined)
    .attr("aria-label", `${step.title}${step.state === "done" ? ", done" : ""}`)
    .children(
      h.span
        .class("deploy-step-mark")
        .attr("aria-hidden", "true")
        .children(step.state === "done" ? icon(h, "check", 13, 2.4) : String(step.number)),
      h.div
        .class("deploy-step-body")
        .children(
          h.h2.class("setting-title").children(step.title),
          h.p.class("setting-sub").children(step.sub),
          ...children,
        ),
    );

const PageMessage = UiSchema.TaggedEnum({
  Picked: { on: Schema.Boolean },
  Saved: { ok: Schema.Boolean },
});

export const DeploysPage = Html.component({
  name: "DeploysPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: PageMessage,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    cloudflare: { query: GetCloudflare, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
  },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      Picked: ($, { on }) =>
        $.evolve({ failed: false }).run(
          UpdateProject.make({ projectId: ProjectId.make($.props.projectId), deploys: on }).pipe(
            Command.match({
              onSuccess: () => PageMessage.Saved({ ok: true }),
              onFailure: () => PageMessage.Saved({ ok: false }),
            }),
          ),
        ),
      Saved: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const project = AsyncResult.getOrElse(h.queries.project, () => null);
      const cloudflare = AsyncResult.getOrElse(h.queries.cloudflare, () => null);
      const admin = AsyncResult.getOrElse(h.queries.me, () => null)?.member.role === "admin";

      if (project === null || cloudflare === null)
        return h.section
          .class("page settings-page")
          .children(h.p.class("page-loading").children("Loading"));

      const on = project.deploys === true;
      const { account } = cloudflare;
      const settingUp = account === null || !on;

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Deploys"),
                h.p
                  .class("page-sub")
                  .children(
                    account === null
                      ? "Put this project live on Cloudflare."
                      : `Put this project live on Cloudflare, in the account ${account.name}.`,
                  ),
              ),
          ),
        settingUp
          ? h.ol.class("deploy-steps").children(
              setupStep(
                h,
                {
                  number: 1,
                  title: "Connect a Cloudflare account",
                  sub:
                    account !== null
                      ? `${account.name} is connected. All projects of this Farstep can use it.`
                      : admin
                        ? "You connect it once, and all projects can use it."
                        : "Ask an admin of this Farstep to connect one. All projects can then use it.",
                  state: account === null ? "now" : "done",
                },
                account === null && admin ? CloudflareSection(h, { key: "deploy-account" }) : null,
              ),
              setupStep(
                h,
                {
                  number: 2,
                  title: "Let this project use it",
                  sub: on
                    ? "Deploys are on for this project."
                    : "Each open change gets a preview at its own address, and each merge goes live.",
                  state: on ? "done" : account === null ? "later" : "now",
                },
                account === null || on
                  ? null
                  : h.div.class("button-row").children(
                      h.button
                        .class("button button-primary")
                        .attr("type", "button")
                        .disabled(h.isRunning(UpdateProject))
                        .on("click", PageMessage.Picked({ on: true }))
                        .children(`Use ${account.name}`),
                    ),
                model.failed
                  ? h.p.class("bad").attr("role", "alert").children("Not saved. Try again.")
                  : null,
              ),
              setupStep(h, {
                number: 3,
                title: "Go live",
                sub: "Deploy a repository, and get its first address.",
                state: "later",
              }),
            )
          : null,
        !on
          ? null
          : h.div.class("setting").children(
              h.h2.class("setting-title").children("Deploys for this project"),
              h.div
                .class("segmented")
                .attr("role", "radiogroup")
                .attr("aria-label", "Deploys for this project")
                .children(
                  [false, true].map((item) =>
                    h.button
                      .key(String(item))
                      .class("segment", on === item && "selected")
                      .attr("type", "button")
                      .attr("role", "radio")
                      .attr("aria-checked", on === item ? "true" : "false")
                      .on("click", PageMessage.Picked({ on: item }))
                      .children(item ? "On" : "Off"),
                  ),
                ),
              h.p
                .class("setting-sub")
                .children(
                  on
                    ? "Deploy steps of this project may use the Cloudflare account."
                    : "This project does not use the Cloudflare account.",
                ),
              model.failed
                ? h.p.class("bad").attr("role", "alert").children("Not saved. Try again.")
                : null,
            ),
        !on
          ? null
          : h.div.class("setting").children(
              h.h2.class("setting-title").children("Repositories"),
              project.repositories.length === 0
                ? h.p.class("setting-sub").children("Add a repository to the project first.")
                : h.div.class("set-list").children(
                    project.repositories.map((repo) =>
                      DeployRow(h, {
                        key: repo.slug,
                        props: {
                          projectId: h.props.projectId,
                          repository: repo.slug,
                          branch: repo.defaultBranch,
                          ready: account !== null,
                        },
                      }),
                    ),
                  ),
              h.p
                .class("setting-sub")
                .children(
                  `A deploy is an action. ${CI_FILE} says what it does and which events start it. Without that file, each merge runs the deploy script of package.json, or Wrangler when the repository has a Wrangler file.`,
                ),
            ),
        on ? PreviewKeys(h, { key: "previews", props: { projectId: h.props.projectId } }) : null,
      );
    },
  })
  .pipe(
    Component.provide([GetProject.layer, GetCloudflare.layer, GetMe.layer, UpdateProject.layer]),
  );
