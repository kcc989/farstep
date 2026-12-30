import {
  CLOUDFLARE_TOKEN_URL,
  CloudflareAccount,
  CloudflareConnected,
} from "@farstep/contract/Cloudflare";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ConnectCloudflare, DisconnectCloudflare, GetCloudflare } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { serviceButton, serviceDialog, serviceLogo, settingsRow } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

/**
 * Deploys to Cloudflare. `CloudflareSection` connects the account of this Farstep
 * (welcome flow, Settings > Tools). A project uses it when its owner says so in the project chat.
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

      const body = AsyncResult.match(lastGood(h.queries.cloudflare), {
        onInitial: () => h.p.class("page-loading").children("Loading"),
        onFailure: (failure) => loadFailed(h, failure, "The Cloudflare account did not load"),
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
