import { type ApiError, Invalid } from "@farstep/contract/Errors";
import {
  appNameProblem,
  defaultAppName,
  type GitHubInstallation,
  type GitHubStatus,
  loginProblem,
} from "@farstep/contract/GitHub";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ForgetGitHubApp, GetGitHub, RefreshGitHub, StartGitHubApp } from "../client/Rpc.ts";
import { CloudflareSection } from "./Cloudflare.ts";
import { GitHostsSection } from "./GitHosts.ts";
import { LinearSection } from "./Linear.ts";
import { CHECK_CONNECTION, TryAgain, lastGood } from "./LoadFailed.ts";
import { icon } from "../ui/Icons.ts";
import {
  serviceButton,
  serviceDialog,
  serviceLogo,
  settingsRow,
  settingsSection,
} from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";

const Owner = Schema.Literals(["me", "org"]);

const Message = UiSchema.TaggedEnum({
  ChangedName: { value: Schema.String },
  PickedOwner: { owner: Owner },
  ChangedOrg: { value: Schema.String },
  Submitted: {},
  Started: { url: Schema.String },
  ClosedStart: {},
  ClickedRefresh: {},
  ClickedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: {},
  Done: { error: Schema.NullOr(Schema.String) },
  ClickedOpen: {},
  ClickedClose: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const errorText = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

const external = (h: H, href: string, text: string, primary = false) =>
  h.a
    .class("button", primary && "button-primary")
    .attr("href", href)
    .attr("target", "_blank")
    .attr("rel", "noreferrer")
    .children(text, icon(h, "external", 14));

const installRow = (h: H, item: GitHubInstallation) =>
  h.div
    .key(String(item.id))
    .class("set-row")
    .children(
      h.span.class("set-row-name").children(item.account),
      h.span
        .class("set-row-meta")
        .children(
          [
            item.accountType === "Organization" ? "Organization" : "Personal",
            item.repositorySelection === "all" ? "all repositories" : "selected repositories",
            item.suspended ? "suspended" : "",
          ]
            .filter((part) => part !== "")
            .join(" · "),
        ),
      h.a
        .class("button button-quiet button-small")
        .attr("href", item.manageUrl)
        .attr("target", "_blank")
        .attr("rel", "noreferrer")
        .children("Manage"),
    );

/** Settings > Tools: the services agents work in, one row each. */
export const IntegrationsPage = Html.component({
  name: "IntegrationsPage",
  /** In the welcome flow, Cloudflare has a step of its own. */
  props: Schema.Struct({ welcome: Schema.Boolean }),
  model: Schema.Struct({
    name: Schema.String,
    owner: Owner,
    org: Schema.String,
    /** The page that posts the manifest, once the owner asked for it. */
    startUrl: Schema.NullOr(Schema.String),
    confirmRemove: Schema.Boolean,
    /** The GitHub window is open. */
    open: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { github: { query: GetGitHub, args: () => ({}) } },
})
  .make({
    init: () => ({
      // GitHub App names are global: a fixed default would be taken after the first deployment.
      name: defaultAppName(),
      owner: "me" as const,
      org: "",
      startUrl: null,
      confirmRemove: false,
      open: false,
      notice: null,
    }),
    update: {
      ChangedName: ($, { value }) => $.evolve({ name: value, notice: null }),
      PickedOwner: ($, { owner }) => $.evolve({ owner, notice: null }),
      ChangedOrg: ($, { value }) => $.evolve({ org: value, notice: null }),
      Submitted: ($) => {
        const organization = $.model.owner === "org" ? $.model.org.trim() : null;

        const problem =
          appNameProblem($.model.name) ??
          (organization === null ? null : loginProblem(organization));

        if (problem !== null) return $.evolve({ notice: problem });

        return $.evolve({ notice: null }).run(
          StartGitHubApp.make({ name: $.model.name.trim(), organization }).pipe(
            Command.match({
              onSuccess: ({ url }) => Message.Started({ url }),
              onFailure: (error) =>
                Message.Done({ error: errorText(error, "Could not start. Try again.") }),
            }),
          ),
        );
      },
      Started: ($, { url }) => $.evolve({ startUrl: url }),
      ClosedStart: ($) => $.evolve({ startUrl: null }),
      ClickedRefresh: ($) =>
        $.evolve({ notice: null }).run(
          RefreshGitHub.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: (error) =>
                Message.Done({ error: errorText(error, "Could not read GitHub.") }),
            }),
          ),
        ),
      ClickedRemove: ($) => $.evolve({ confirmRemove: true }),
      CancelledRemove: ($) => $.evolve({ confirmRemove: false }),
      ConfirmedRemove: ($) =>
        $.evolve({ confirmRemove: false, startUrl: null }).run(
          ForgetGitHubApp.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not remove the App." }),
            }),
          ),
        ),
      Done: ($, { error }) => $.evolve({ notice: error }),
      ClickedOpen: ($) => $.evolve({ open: true, notice: null }),
      ClickedClose: ($) => $.evolve({ open: false, startUrl: null, confirmRemove: false }),
    },
    view: (h, model) => {
      const now = Date.now();

      const createForm = () =>
        h.div.class("setting").children(
          h.p
            .class("setting-sub")
            .children(
              "GitHub opens with the App filled in. Create it there, then pick the repositories agents may use.",
            ),
          h.form
            .class("github-form")
            .on("submit", Message.Submitted(), { preventDefault: true })
            .children(
              h.label.class("field").children(
                h.span.class("field-label small").children("App name"),
                h.input
                  .attr("maxlength", "34")
                  .attr("aria-label", "GitHub App name")
                  .value(model.name)
                  .on("input", ({ value }) => Message.ChangedName({ value })),
              ),
              h.div
                .class("segmented")
                .attr("role", "radiogroup")
                .attr("aria-label", "Where to create the App")
                .children(
                  (["me", "org"] as const).map((owner) =>
                    h.button
                      .key(owner)
                      .class("segment", model.owner === owner && "selected")
                      .attr("type", "button")
                      .attr("role", "radio")
                      .attr("aria-checked", model.owner === owner ? "true" : "false")
                      .on("click", Message.PickedOwner({ owner }))
                      .children(owner === "me" ? "My account" : "An organization"),
                  ),
                ),
              model.owner === "org"
                ? h.label.class("field").children(
                    h.span.class("field-label small").children("Organization"),
                    h.input
                      .class("mono")
                      .attr("placeholder", "acme")
                      .attr("aria-label", "Organization login")
                      .value(model.org)
                      .on("input", ({ value }) => Message.ChangedOrg({ value })),
                  )
                : null,
              h.div
                .class("button-row")
                .children(
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(h.isRunning(StartGitHubApp))
                    .children("Create on GitHub"),
                ),
            ),
          model.startUrl === null
            ? null
            : h.div
                .class("github-next")
                .children(
                  h.p.children(
                    "GitHub asks you to confirm the App, then where to install it. Pick the repositories agents may use, then come back here.",
                  ),
                  h.div
                    .class("button-row")
                    .children(
                      external(h, model.startUrl, "Continue on GitHub", true),
                      h.button
                        .class("button button-quiet")
                        .attr("type", "button")
                        .on("click", Message.ClosedStart())
                        .children("Cancel"),
                    ),
                ),
        );

      const connected = (status: GitHubStatus) => {
        const app = status.app;

        if (app === null) return null;

        const installUrl = `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new`;
        const refreshing = h.isRunning(RefreshGitHub);

        return h.div.class("setting").children(
          h.div.class("setting-head").children(
            h.div.children(
              h.h3.class("setting-title").children(app.name),
              h.p
                .class("setting-sub")
                .children(
                  `App on ${app.owner}. `,
                  status.lastEventAt === null
                    ? "No webhook events yet."
                    : `Last webhook event ${ago(status.lastEventAt, now) === "now" ? "just now" : `${ago(status.lastEventAt, now)} ago`}.`,
                ),
            ),
            h.div.class("button-row").children(
              external(h, app.htmlUrl, "App settings"),
              h.button
                .class("button")
                .attr("type", "button")
                .disabled(refreshing)
                .on("click", Message.ClickedRefresh())
                .children(refreshing ? "Refreshing" : "Refresh"),
            ),
          ),
          status.appApiUrl === null || status.appApiUrl === status.apiUrl
            ? null
            : h.div
                .class("github-next")
                .attr("role", "status")
                .children(
                  h.p.children(
                    `Farstep has a new address. The App still sends webhooks to ${status.appApiUrl}. Press Refresh to move them to ${status.apiUrl}.`,
                  ),
                ),
          status.installations.length === 0
            ? h.div
                .class("github-next")
                .children(
                  h.p.children(
                    "Install the App on your account or an organization and pick the repositories agents may use.",
                  ),
                  h.div
                    .class("button-row")
                    .children(external(h, installUrl, "Install on GitHub", true)),
                )
            : h.div
                .class("set-list")
                .children(status.installations.map((item) => installRow(h, item))),
          status.installations.length === 0
            ? null
            : h.p
                .class("setting-sub")
                .children(
                  `To start work from GitHub, write @${app.slug} in a comment on an issue or a pull request.`,
                ),
          status.installations.length === 0
            ? null
            : h.div
                .class("button-row")
                .children(
                  external(h, installUrl, "Install on another account"),
                  model.confirmRemove
                    ? h.span
                        .class("github-remove")
                        .children(
                          h.span.children("Remove the App from Farstep?"),
                          h.button
                            .class("button button-small button-danger")
                            .attr("type", "button")
                            .on("click", Message.ConfirmedRemove())
                            .children("Remove"),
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
                        .children("Remove App"),
                ),
        );
      };

      const status = AsyncResult.getOrElse(h.queries.github, () => null);
      const app = status?.app ?? null;

      const sub = () => {
        if (AsyncResult.isFailure(lastGood(h.queries.github)))
          return `GitHub did not load. ${CHECK_CONNECTION}`;

        if (status === null) return "Loading";

        if (app === null) return "Agents open pull requests and answer reviews.";

        if (status.installations.length === 0) return "One step left: pick the repositories.";

        const accounts = status.installations.map((item) => item.account).join(", ");
        const heard = status.lastEventAt === null ? null : ago(status.lastEventAt, now);

        return heard === null
          ? `Connected to ${accounts}.`
          : `Connected to ${accounts}. Heard from it ${heard === "now" ? "just now" : `${heard} ago`}.`;
      };

      return h.div.class("st-page").children(
        settingsSection(
          h,
          "Services",
          settingsRow(
            h,
            { label: "GitHub", sub: sub(), lead: serviceLogo(h, "github") },
            status === null
              ? AsyncResult.isFailure(lastGood(h.queries.github))
                ? TryAgain(h, { key: "again", props: {} })
                : null
              : serviceButton(
                  h,
                  "GitHub",
                  app === null
                    ? "Connect"
                    : status.installations.length === 0
                      ? "Finish"
                      : "Manage",
                  Message.ClickedOpen(),
                ),
          ),
          h.props.welcome ? null : GitHostsSection(h, { key: "git-hosts" }),
          LinearSection(h, { key: "linear" }),
          h.props.welcome ? null : CloudflareSection(h, { key: "cloudflare" }),
        ),
        model.open && status !== null
          ? serviceDialog(
              h,
              {
                service: "github",
                title: app === null ? "Connect GitHub" : "GitHub",
                progress:
                  app === null
                    ? { step: 1, of: 2 }
                    : status.installations.length === 0
                      ? { step: 2, of: 2 }
                      : null,
                close: Message.ClickedClose(),
              },
              model.notice === null
                ? null
                : h.p.class("bad").attr("role", "alert").children(model.notice),
              app === null ? createForm() : connected(status),
              h.p
                .class("st-note")
                .children(
                  "Agents never see the token. Farstep adds one that lasts an hour to each GitHub request.",
                ),
            )
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      GetGitHub.layer,
      StartGitHubApp.layer,
      RefreshGitHub.layer,
      ForgetGitHubApp.layer,
    ]),
  );
