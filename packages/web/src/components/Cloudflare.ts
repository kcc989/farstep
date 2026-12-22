import type { CloudflareStatus } from "@farstep/contract/Cloudflare";
import { originOf } from "@farstep/contract/CloudflareReturn";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import { type Action, CI_FILE, DEPLOY_ACTION, type Pipeline } from "@farstep/contract/Checks";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DisconnectCloudflare,
  GetCloudflare,
  GetMe,
  GetProject,
  ListActions,
  ListPipelines,
  PickCloudflareAccount,
  StartCloudflareSignIn,
  StartPipeline,
  UpdateProject,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { serviceButton, serviceDialog, serviceLogo, settingsRow } from "../ui/Settings.ts";
import { whenOf } from "./Checks.ts";
import { ago } from "../ui/View.ts";

/**
 * Deploys to Cloudflare. `CloudflareSection` connects the account of this Farstep
 * (welcome flow, Settings > Tools); `DeploysPage` is a project's section.
 */

const errorText = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

/* ---------- the connection ---------- */

const Message = UiSchema.TaggedEnum({
  /** `connectedAt`: the connection that the new one replaces. */
  ClickedConnect: { connectedAt: Schema.NullOr(Schema.Number) },
  Started: { url: Schema.String },
  PickedAccount: { id: Schema.String },
  ClickedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: {},
  ClickedOpen: {},
  ClickedClose: {},
  Done: { error: Schema.NullOr(Schema.String) },
});

export const CloudflareSection = Html.component({
  name: "CloudflareSection",
  model: Schema.Struct({
    /** Cloudflare's page, once the Api made it. */
    startUrl: Schema.NullOr(Schema.String),
    /** The connection when the sign-in started: another one now means that it is done. */
    startedFrom: Schema.NullOr(Schema.Number),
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
      startUrl: null,
      startedFrom: null,
      confirmRemove: false,
      open: false,
      notice: null,
    }),
    update: {
      ClickedConnect: ($, { connectedAt }) =>
        $.evolve({ notice: null, startUrl: null, startedFrom: connectedAt }).run(
          StartCloudflareSignIn.make({}).pipe(
            Command.match({
              onSuccess: ({ url }) => Message.Started({ url }),
              onFailure: (error) =>
                Message.Done({ error: errorText(error, "Could not start. Try again.") }),
            }),
          ),
        ),
      Started: ($, { url }) => $.evolve({ startUrl: url }),
      PickedAccount: ($, { id }) =>
        $.evolve({ notice: null }).run(
          PickCloudflareAccount.make({ accountId: id }).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: (error) =>
                Message.Done({ error: errorText(error, "Could not pick the account. Try again.") }),
            }),
          ),
        ),
      ClickedRemove: ($) => $.evolve({ confirmRemove: true }),
      CancelledRemove: ($) => $.evolve({ confirmRemove: false }),
      ConfirmedRemove: ($) =>
        $.evolve({ confirmRemove: false, startUrl: null }).run(
          DisconnectCloudflare.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not disconnect Cloudflare." }),
            }),
          ),
        ),
      ClickedOpen: ($) => $.evolve({ open: true, notice: null }),
      ClickedClose: ($) => $.evolve({ open: false, startUrl: null, confirmRemove: false }),
      Done: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const status = AsyncResult.getOrElse(h.queries.cloudflare, () => null);
      const connectedAt = status?.connectedAt ?? null;
      // A link works once, so it goes when the sign-in is done.
      const startUrl = connectedAt === model.startedFrom ? model.startUrl : null;

      const connect = (label: string, primary: boolean) =>
        startUrl === null
          ? h.button
              .class("button", primary && "button-primary")
              .attr("type", "button")
              .disabled(h.isRunning(StartCloudflareSignIn))
              .on("click", Message.ClickedConnect({ connectedAt }))
              .children(label)
          : h.a
              .class("button button-primary")
              .attr("href", startUrl)
              .attr("target", "_blank")
              .attr("rel", "noreferrer")
              .children("Continue on Cloudflare", icon(h, "external", 14));

      const returnsTo =
        startUrl === null ? null : originOf(new URL(startUrl).searchParams.get("state") ?? "");

      const check =
        returnsTo === null
          ? null
          : h.p
              .class("setting-sub")
              .children(`On the way back, check that the page shows ${returnsTo}.`);

      const signIn = h.div
        .class("setting")
        .children(
          h.p
            .class("st-dialog-text")
            .children(
              "Sign in on Cloudflare and pick your accounts. Farstep asks to deploy your projects and to read usage, for the cost on the Usage page. You can turn off what you do not want.",
            ),
          h.div.class("button-row").children(connect("Connect Cloudflare", true)),
          check,
        );

      const accountPicker = ({ account, accounts }: CloudflareStatus) =>
        h.div.class("field").children(
          h.span.class("field-label small").children("Projects deploy to"),
          h.div
            .class("set-list")
            .attr("role", "radiogroup")
            .attr("aria-label", "Account for deploys")
            .children(
              accounts.map((item) =>
                h.button
                  .key(item.id)
                  .class("set-row set-row-button")
                  .attr("type", "button")
                  .attr("role", "radio")
                  .attr("aria-checked", item.id === account?.id ? "true" : "false")
                  .disabled(h.isRunning(PickCloudflareAccount))
                  .on("click", Message.PickedAccount({ id: item.id }))
                  .children(
                    h.span.class("set-row-name").children(item.name),
                    item.id === account?.id ? icon(h, "check", 14, 2) : null,
                  ),
              ),
            ),
        );

      const connected = (connection: CloudflareStatus, at: number) => {
        const since = ago(at, Date.now());

        const permission = (name: string, allowed: boolean) =>
          h.div
            .key(name)
            .class("set-row")
            .children(
              h.span.class("set-row-name").children(name),
              h.span.class("set-row-meta").children(allowed ? "Allowed" : "Not allowed"),
            );

        return h.div
          .class("setting")
          .children(
            h.div
              .class("set-list")
              .children(
                permission("Deploy projects", connection.deploys),
                permission("Read usage and cost", connection.usage),
              ),
            connection.deploys ? accountPicker(connection) : null,
            h.p
              .class("setting-sub")
              .children(
                `Connected ${since === "now" ? "just now" : `${since} ago`}. To change what is allowed, connect again.`,
              ),
            h.div
              .class("button-row")
              .children(
                connect("Connect again", false),
                model.confirmRemove
                  ? h.span
                      .class("github-remove")
                      .children(
                        h.span.children("Stop deploys and the cost report?"),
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
            check,
          );
      };

      const isConnected = connectedAt !== null;

      const summary = () => {
        if (status === null || !isConnected)
          return "Deploy projects to your account, and see what Farstep costs.";

        if (status.account !== null) return `Projects deploy to ${status.account.name}.`;

        return status.deploys ? "Pick the account that projects deploy to." : "Connected.";
      };

      return h.div.class("st-item").children(
        settingsRow(
          h,
          { label: "Cloudflare", sub: summary(), lead: serviceLogo(h, "cloudflare") },
          status === null
            ? null
            : serviceButton(
                h,
                "Cloudflare",
                isConnected ? "Manage" : "Connect",
                Message.ClickedOpen(),
              ),
        ),
        model.open
          ? serviceDialog(
              h,
              {
                service: "cloudflare",
                title: isConnected ? "Cloudflare" : "Connect Cloudflare",
                progress: null,
                close: Message.ClickedClose(),
              },
              model.notice === null
                ? null
                : h.p.class("bad").attr("role", "alert").children(model.notice),
              AsyncResult.match(h.queries.cloudflare, {
                onInitial: () => h.p.class("page-loading").children("Loading"),
                onFailure: () =>
                  h.p.class("bad").children("Could not load the Cloudflare connection."),
                onSuccess: ({ value }) =>
                  value.connectedAt === null ? signIn : connected(value, value.connectedAt),
              }),
              h.p
                .class("st-note")
                .children(
                  "Agents never see the sign-in. Farstep uses it only for a deploy, in projects where deploys are on, and to read usage.",
                ),
            )
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      GetCloudflare.layer,
      StartCloudflareSignIn.layer,
      PickCloudflareAccount.layer,
      DisconnectCloudflare.layer,
    ]),
  );

/* ---------- a project's deploys ---------- */

const isLive = (pipeline: Pipeline) => pipeline.state === "queued" || pipeline.state === "running";

const deployStep = (pipeline: Pipeline) => pipeline.steps.find((step) => step.kind === "deploy");

/** How the newest deploy stands, in a few words. */
const standing = (pipeline: Pipeline | undefined) => {
  if (pipeline === undefined) return "Not deployed yet";

  if (isLive(pipeline)) return deployStep(pipeline) === undefined ? "Running checks" : "Deploying";

  const at = ago(pipeline.endedAt ?? pipeline.createdAt, Date.now());
  const when = at === "now" ? "just now" : `${at} ago`;

  if (deployStep(pipeline)?.state === "success") return `Deployed ${when}`;

  return pipeline.state === "cancelled" ? `Cancelled ${when}` : `Failed ${when}`;
};

const RowMessage = UiSchema.TaggedEnum({
  ClickedDeploy: {},
  Done: { error: Schema.NullOr(Schema.String) },
});

/** One repository: how its last deploy went, where it is live, and Deploy. */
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
      Done: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const { projectId, repository, branch, ready } = h.props;

      const all = AsyncResult.getOrElse(h.queries.pipelines, (): ReadonlyArray<Pipeline> => []);

      // Checks alone are not a deploy: the default branch's pipelines that deployed, or had to.
      const deploys = all.filter(
        (item) =>
          item.branch === branch &&
          (deployStep(item) !== undefined || (item.action === DEPLOY_ACTION.name && isLive(item))),
      );

      const actions = AsyncResult.getOrElse(h.queries.actions, (): ReadonlyArray<Action> => []);
      const action = actions.find((item) => item.name === DEPLOY_ACTION.name);
      const last = deploys[0];
      const failed = last !== undefined && !isLive(last) && last.state === "failure";
      const addresses = deploys.find((item) => item.addresses !== undefined)?.addresses ?? [];

      return h.div.class("deploy-row").children(
        h.div.class("deploy-main").children(
          h.span.class("set-row-name").children(repository),
          h.span
            .class("deploy-state", failed && "danger")
            .children(AsyncResult.isInitial(h.queries.pipelines) ? "" : standing(last)),
          action === undefined ? null : h.span.class("deploy-state").children(whenOf(action)),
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
        ),
        h.a
          .class("button button-quiet button-small")
          .attr("href", AppRoute.Checks.href({ params: { projectId, repository } }))
          .children("Logs"),
        h.button
          .class("button button-small")
          .attr("type", "button")
          .attr("title", `Deploy the tip of ${branch}`)
          .disabled(!ready || h.isRunning(StartPipeline) || (last !== undefined && isLive(last)))
          .on("click", RowMessage.ClickedDeploy())
          .children("Deploy"),
      );
    },
  })
  .pipe(Component.provide([ListActions.layer, ListPipelines.layer, StartPipeline.layer]));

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
        account === null
          ? h.div
              .class("github-next")
              .children(
                h.p.children(
                  admin
                    ? "No Cloudflare account is connected to this Farstep yet. You connect it once, for all projects."
                    : "No Cloudflare account is connected to this Farstep yet. Ask an admin to connect one.",
                ),
                admin
                  ? h.div
                      .class("button-row")
                      .children(
                        h.a
                          .class("button button-primary")
                          .attr("href", AppRoute.Tools.href())
                          .children("Connect Cloudflare"),
                      )
                  : null,
              )
          : null,
        account === null && !on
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
      );
    },
  })
  .pipe(
    Component.provide([GetProject.layer, GetCloudflare.layer, GetMe.layer, UpdateProject.layer]),
  );
