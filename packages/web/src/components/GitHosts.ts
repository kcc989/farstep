import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { addressIn, addressProblem, type GitHostInfo } from "@farstep/contract/GitHosts";
import { GitServer } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ConnectGitHost, ForgetGitHost, ListGitHosts } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { serviceButton, serviceDialog, settingsRow } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";

/**
 * Git hosts beside github.com, in Settings > Tools: GitHub Enterprise Server, GitLab.com or
 * a GitLab of one's own. An admin gives each one an access token.
 */

const Kind = GitServer.fields.kind;

type Kind = typeof Kind.Type;

const KINDS: ReadonlyArray<readonly [Kind, string]> = [
  ["gitlab", "GitLab"],
  ["github", "GitHub Enterprise"],
];

/** Where a person makes the token, and what it must be allowed to do. */
const tokenHelp = (kind: Kind) =>
  kind === "gitlab"
    ? {
        path: "/-/user_settings/personal_access_tokens?name=Farstep&scopes=api",
        text: "Make an access token with the scope api. A token of a group or of a bot user is best: agents reach only what it reaches, and their work carries its name.",
      }
    : {
        path: "/settings/personal-access-tokens/new",
        text: "Make a fine-grained token for the repositories that agents may use, with read and write access to contents, pull requests, issues, workflows and actions, and read access to checks and commit statuses.",
      };

const Message = UiSchema.TaggedEnum({
  ClickedOpen: {},
  ClickedClose: {},
  ClickedAdd: {},
  CancelledAdd: {},
  PickedKind: { kind: Kind },
  ChangedAddress: { value: Schema.String },
  ChangedToken: { value: Schema.String },
  Submitted: {},
  ClickedRemove: { address: Schema.String },
  CancelledRemove: {},
  ConfirmedRemove: { address: Schema.String },
  Connected: {},
  Removed: {},
  Failed: { error: Schema.String },
});

type Msg = typeof Message.Type;

const errorText = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

const kindName = (kind: Kind) => (kind === "gitlab" ? "GitLab" : "GitHub Enterprise");

const hostRow = (h: Html.H<Msg>, host: GitHostInfo, removing: boolean) =>
  h.div
    .key(host.address)
    .class("set-row")
    .children(
      h.span.class("set-row-icon").children(icon(h, "fork", 16)),
      h.span.class("set-row-name").children(host.address),
      h.span
        .class("set-row-meta")
        .children(
          `${kindName(host.kind)}, as ${host.account}, ${ago(host.connectedAt, Date.now()) === "now" ? "just now" : `${ago(host.connectedAt, Date.now())} ago`}`,
        ),
      removing
        ? h.span.class("github-remove").children(
            h.button
              .class("button button-small button-danger")
              .attr("type", "button")
              .on("click", Message.ConfirmedRemove({ address: host.address }))
              .children("Disconnect"),
            h.button
              .class("button button-quiet button-small")
              .attr("type", "button")
              .on("click", Message.CancelledRemove())
              .children("Keep"),
          )
        : h.button
            .class("button button-quiet button-small")
            .attr("type", "button")
            .attr("aria-label", `Disconnect ${host.address}`)
            .on("click", Message.ClickedRemove({ address: host.address }))
            .children("Disconnect"),
    );

export const GitHostsSection = Html.component({
  name: "GitHostsSection",
  model: Schema.Struct({
    open: Schema.Boolean,
    /** The form shows over the list of hosts. */
    adding: Schema.Boolean,
    kind: Kind,
    address: Schema.String,
    token: Schema.String,
    /** The host whose removal waits for a second press. */
    removing: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { hosts: { query: ListGitHosts, args: () => ({}) } },
})
  .make({
    init: () => ({
      open: false,
      adding: false,
      kind: "gitlab" as const,
      address: "gitlab.com",
      token: "",
      removing: null,
      notice: null,
    }),
    update: {
      ClickedOpen: ($) => $.evolve({ open: true, notice: null }),
      ClickedClose: ($) =>
        $.evolve({ open: false, adding: false, token: "", removing: null, notice: null }),
      ClickedAdd: ($) => $.evolve({ adding: true, notice: null }),
      CancelledAdd: ($) => $.evolve({ adding: false, token: "", notice: null }),
      PickedKind: ($, { kind }) => {
        // GitLab.com is the usual answer for GitLab; an Enterprise server has no usual one.
        const untouched = $.model.address === "" || $.model.address === "gitlab.com";

        return $.evolve({
          kind,
          address: untouched ? (kind === "gitlab" ? "gitlab.com" : "") : $.model.address,
          notice: null,
        });
      },
      ChangedAddress: ($, { value }) => $.evolve({ address: value, notice: null }),
      ChangedToken: ($, { value }) => $.evolve({ token: value, notice: null }),
      Submitted: ($) => {
        const { kind, token } = $.model;
        const address = addressIn($.model.address);
        const problem = addressProblem(address);

        if (problem !== null) return $.evolve({ notice: problem });

        if (token.trim() === "") return $.evolve({ notice: "Paste the token first." });

        return $.evolve({ notice: null }).run(
          ConnectGitHost.make({ kind, address, token: token.trim() }).pipe(
            Command.match({
              onSuccess: () => Message.Connected(),
              onFailure: (error) =>
                Message.Failed({
                  error: errorText(error, "Could not check the token. Try again."),
                }),
            }),
          ),
        );
      },
      ClickedRemove: ($, { address }) => $.evolve({ removing: address }),
      CancelledRemove: ($) => $.evolve({ removing: null }),
      ConfirmedRemove: ($, { address }) =>
        $.evolve({ removing: null }).run(
          ForgetGitHost.make({ address }).pipe(
            Command.match({
              onSuccess: () => Message.Removed(),
              onFailure: () => Message.Failed({ error: `Could not disconnect ${address}.` }),
            }),
          ),
        ),
      Connected: ($) => $.evolve({ adding: false, token: "", notice: null }),
      Removed: ($) => $.evolve({ notice: null }),
      Failed: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const status = AsyncResult.getOrElse(h.queries.hosts, () => null);
      const hosts = status ?? [];
      const help = tokenHelp(model.kind);
      const address = addressIn(model.address);
      const busy = h.isRunning(ConnectGitHost);

      const form = () =>
        h.form
          .class("github-form")
          .on("submit", Message.Submitted(), { preventDefault: true })
          .children(
            h.div
              .class("segmented")
              .attr("role", "radiogroup")
              .attr("aria-label", "Kind of Git host")
              .children(
                KINDS.map(([kind, label]) =>
                  h.button
                    .key(kind)
                    .class("segment", model.kind === kind && "selected")
                    .attr("type", "button")
                    .attr("role", "radio")
                    .attr("aria-checked", model.kind === kind ? "true" : "false")
                    .on("click", Message.PickedKind({ kind }))
                    .children(label),
                ),
              ),
            h.label.class("field").children(
              h.span.class("field-label small").children("Address"),
              h.input
                .class("mono")
                .attr("aria-label", "Address of the Git host")
                .attr("placeholder", "git.example.com")
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .value(model.address)
                .on("input", ({ value }) => Message.ChangedAddress({ value })),
            ),
            h.p.class("setting-sub").children(help.text),
            addressProblem(address) === null
              ? h.div.class("button-row").children(
                  h.a
                    .class("button")
                    .attr("href", `https://${address}${help.path}`)
                    .attr("target", "_blank")
                    .attr("rel", "noreferrer")
                    .children(`Make a token on ${address}`, icon(h, "external", 14)),
                )
              : null,
            h.label.class("field").children(
              h.span.class("field-label small").children("Access token"),
              h.input
                .class("mono")
                .attr("type", "password")
                .attr("autocomplete", "off")
                .attr("aria-label", "Access token")
                .value(model.token)
                .on("input", ({ value }) => Message.ChangedToken({ value })),
            ),
            h.div.class("button-row").children(
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(busy)
                .children(busy ? "Checking" : "Connect"),
              hosts.length === 0
                ? null
                : h.button
                    .class("button button-quiet")
                    .attr("type", "button")
                    .on("click", Message.CancelledAdd())
                    .children("Cancel"),
            ),
          );

      return h.div.class("st-item").children(
        settingsRow(
          h,
          {
            label: "Other Git hosts",
            sub:
              status === null
                ? AsyncResult.isInitial(h.queries.hosts)
                  ? "Loading"
                  : "GitLab and GitHub Enterprise."
                : hosts.length === 0
                  ? "GitLab and GitHub Enterprise."
                  : `Connected to ${hosts.map((host) => host.address).join(", ")}.`,
            lead: h.span
              .class("logo-tile")
              .attr("aria-hidden", "true")
              .children(icon(h, "fork", 20)),
          },
          status === null
            ? null
            : serviceButton(
                h,
                "other Git hosts",
                hosts.length === 0 ? "Connect" : "Manage",
                Message.ClickedOpen(),
              ),
        ),
        model.open
          ? serviceDialog(
              h,
              {
                service: null,
                title: hosts.length === 0 || model.adding ? "Connect a Git host" : "Git hosts",
                progress: null,
                close: Message.ClickedClose(),
              },
              model.notice === null
                ? null
                : h.p.class("bad").attr("role", "alert").children(model.notice),
              hosts.length === 0 || model.adding
                ? form()
                : h.div
                    .class("setting")
                    .children(
                      h.div
                        .class("set-list")
                        .children(
                          hosts.map((host) => hostRow(h, host, model.removing === host.address)),
                        ),
                      h.div
                        .class("button-row")
                        .children(
                          h.button
                            .class("button")
                            .attr("type", "button")
                            .on("click", Message.ClickedAdd())
                            .children("Connect another"),
                        ),
                    ),
              h.p
                .class("st-note")
                .children(
                  "Agents never see the token. Farstep adds it to requests for the repositories of their project. Farstep must reach the host from the internet.",
                ),
            )
          : null,
      );
    },
  })
  .pipe(Component.provide([ListGitHosts.layer, ConnectGitHost.layer, ForgetGitHost.layer]));
