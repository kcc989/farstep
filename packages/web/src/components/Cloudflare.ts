import {
  CLOUDFLARE_TOKEN_URL,
  CloudflareAccount,
  CloudflareConnected,
  DeployMode,
} from "@farstep/contract/Cloudflare";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import { CI_FILE, type Pipeline } from "@farstep/contract/Checks";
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
  ListPipelines,
  StartPipeline,
  UpdateProject,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";

/**
 * Deploys to Cloudflare. `CloudflareSection` connects the account of this Farstep
 * (welcome flow, Settings > Integrations); `DeploysPage` is a project's section.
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
                                ? ""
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
                          model.confirmRemove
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

      return h.div
        .class("setting")
        .children(
          h.div
            .class("models-head")
            .children(
              h.span.class("mono-tile").attr("aria-hidden", "true").children("CF"),
              h.div.children(
                h.h2.class("setting-title").children("Cloudflare"),
                h.p
                  .class("setting-sub")
                  .children("The account that projects on this Farstep deploy to."),
              ),
            ),
          model.notice === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(model.notice),
          body,
          h.div
            .class("lock-note")
            .children(
              icon(h, "lock", 15),
              h.span.children(
                "Agents never get the token. The network proxy adds it only to a deploy step, and only in projects where deploys are on.",
              ),
            ),
        );
    },
  })
  .pipe(
    Component.provide([GetCloudflare.layer, ConnectCloudflare.layer, DisconnectCloudflare.layer]),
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
            deploy: true,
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
          (deployStep(item) !== undefined || (item.trigger === "manual" && isLive(item))),
      );

      const last = deploys[0];
      const failed = last !== undefined && !isLive(last) && last.state === "failure";
      const addresses = deploys.find((item) => item.addresses !== undefined)?.addresses ?? [];

      return h.div.class("deploy-row").children(
        h.div.class("deploy-main").children(
          h.span.class("set-row-name").children(repository),
          h.span
            .class("deploy-state", failed && "danger")
            .children(AsyncResult.isInitial(h.queries.pipelines) ? "" : standing(last)),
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
  .pipe(Component.provide([ListPipelines.layer, StartPipeline.layer]));

const PageMessage = UiSchema.TaggedEnum({
  PickedMode: { mode: DeployMode },
  Saved: { ok: Schema.Boolean },
});

const MODES: Record<DeployMode, { readonly label: string; readonly note: string }> = {
  off: { label: "Off", note: "This project does not use the Cloudflare account." },
  manual: { label: "When I press Deploy", note: "Nothing deploys until a person presses Deploy." },
  merge: {
    label: "After each merge",
    note: "Each merge to the default branch runs the checks, then deploys. You can also press Deploy.",
  },
};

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
      PickedMode: ($, { mode }) =>
        $.evolve({ failed: false }).run(
          UpdateProject.make({ projectId: ProjectId.make($.props.projectId), deploy: mode }).pipe(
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

      const mode = project.deploy ?? "off";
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
                          .attr("href", AppRoute.Integrations.href())
                          .children("Connect Cloudflare"),
                      )
                  : null,
              )
          : null,
        account === null && mode === "off"
          ? null
          : h.div.class("setting").children(
              h.h2.class("setting-title").children("When to deploy"),
              h.div
                .class("segmented")
                .attr("role", "radiogroup")
                .attr("aria-label", "When to deploy")
                .children(
                  DeployMode.literals.map((item) =>
                    h.button
                      .key(item)
                      .class("segment", mode === item && "selected")
                      .attr("type", "button")
                      .attr("role", "radio")
                      .attr("aria-checked", mode === item ? "true" : "false")
                      .on("click", PageMessage.PickedMode({ mode: item }))
                      .children(MODES[item].label),
                  ),
                ),
              h.p.class("setting-sub").children(MODES[mode].note),
              model.failed
                ? h.p.class("bad").attr("role", "alert").children("Not saved. Try again.")
                : null,
            ),
        mode === "off"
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
                  `A deploy uses the deploy step of ${CI_FILE}. Without that file it runs the deploy script of package.json, or Wrangler when the repository has a Wrangler file.`,
                ),
            ),
      );
    },
  })
  .pipe(
    Component.provide([GetProject.layer, GetCloudflare.layer, GetMe.layer, UpdateProject.layer]),
  );
