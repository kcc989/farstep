import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { credentialProblem, type LinearStatus } from "@farstep/contract/Linear";
import type { Project } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ForgetLinear,
  GetLinear,
  ListProjects,
  MovedLinearApp,
  SaveLinearApp,
  SetLinearProject,
  StartLinearSignIn,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({
  ChangedClientId: { value: Schema.String },
  ChangedClientSecret: { value: Schema.String },
  ChangedWebhookSecret: { value: Schema.String },
  Saved: {},
  ClickedEdit: {},
  CancelledEdit: {},
  ClickedConnect: {},
  Started: { url: Schema.String },
  PickedProject: { value: Schema.String },
  ClickedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: {},
  ClickedMoved: {},
  Done: { error: Schema.NullOr(Schema.String) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/** Linear's form for a new OAuth application. */
const NEW_APP_URL = "https://linear.app/settings/api/applications/new";

const errorText = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

const external = (h: H, href: string, text: string, primary = false) =>
  h.a
    .class("button", primary && "button-primary")
    .attr("href", href)
    .attr("target", "_blank")
    .attr("rel", "noreferrer")
    .children(text, icon(h, "external", 14));

/** A value to paste into Linear's form. */
const pasteRow = (h: H, label: string, value: string) =>
  h.label
    .class("field")
    .children(
      h.span.class("field-label small").children(label),
      h.input.class("mono").attr("readonly", "").attr("aria-label", label).value(value),
    );

const secretField = (
  h: H,
  label: string,
  value: string,
  onInput: (value: string) => Msg,
  placeholder: string,
) =>
  h.label.class("field").children(
    h.span.class("field-label small").children(label),
    h.input
      .class("mono")
      .attr("type", "password")
      .attr("autocomplete", "off")
      .attr("placeholder", placeholder)
      .attr("aria-label", label)
      .value(value)
      .on("input", (event) => onInput(event.value)),
  );

/** Settings > Integrations > Linear: the OAuth app agents act as. */
export const LinearSection = Html.component({
  name: "LinearSection",
  model: Schema.Struct({
    clientId: Schema.String,
    clientSecret: Schema.String,
    webhookSecret: Schema.String,
    /** Showing the app form again over a saved app. */
    editing: Schema.Boolean,
    /** Linear's consent page, once the owner asked for it. */
    startUrl: Schema.NullOr(Schema.String),
    confirmRemove: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    linear: { query: GetLinear, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      clientId: "",
      clientSecret: "",
      webhookSecret: "",
      editing: false,
      startUrl: null,
      confirmRemove: false,
      notice: null,
    }),
    update: {
      ChangedClientId: ($, { value }) => $.evolve({ clientId: value, notice: null }),
      ChangedClientSecret: ($, { value }) => $.evolve({ clientSecret: value, notice: null }),
      ChangedWebhookSecret: ($, { value }) => $.evolve({ webhookSecret: value, notice: null }),
      Saved: ($) => {
        const { clientId, clientSecret, webhookSecret } = $.model;

        const problem =
          credentialProblem("client ID", clientId) ??
          credentialProblem("client secret", clientSecret) ??
          (webhookSecret.trim() === ""
            ? null
            : credentialProblem("webhook signing secret", webhookSecret));

        if (problem !== null) return $.evolve({ notice: problem });

        return $.evolve({ notice: null }).run(
          SaveLinearApp.make({ clientId, clientSecret, webhookSecret }).pipe(
            Command.match({
              onSuccess: () => Message.CancelledEdit(),
              onFailure: (error) =>
                Message.Done({ error: errorText(error, "Could not save the app. Try again.") }),
            }),
          ),
        );
      },
      ClickedEdit: ($) => $.evolve({ editing: true, notice: null }),
      CancelledEdit: ($) =>
        $.evolve({ editing: false, clientSecret: "", webhookSecret: "", startUrl: null }),
      ClickedConnect: ($) =>
        $.evolve({ notice: null }).run(
          StartLinearSignIn.make({}).pipe(
            Command.match({
              onSuccess: ({ url }) => Message.Started({ url }),
              onFailure: (error) =>
                Message.Done({ error: errorText(error, "Could not start. Try again.") }),
            }),
          ),
        ),
      Started: ($, { url }) => $.evolve({ startUrl: url }),
      PickedProject: ($, { value }) =>
        $.run(
          SetLinearProject.make({ projectId: value === "" ? null : value }).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not save the project." }),
            }),
          ),
        ),
      ClickedRemove: ($) => $.evolve({ confirmRemove: true }),
      CancelledRemove: ($) => $.evolve({ confirmRemove: false }),
      ConfirmedRemove: ($) =>
        $.evolve({ confirmRemove: false, startUrl: null, editing: false }).run(
          ForgetLinear.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not remove Linear." }),
            }),
          ),
        ),
      ClickedMoved: ($) =>
        $.evolve({ notice: null }).run(
          MovedLinearApp.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not save that." }),
            }),
          ),
        ),
      Done: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const now = Date.now();

      const appForm = (status: LinearStatus) =>
        h.div.class("setting").children(
          h.ol
            .class("setting-sub linear-steps")
            .children(
              h.li.children(
                "In Linear, open ",
                h.a
                  .attr("href", NEW_APP_URL)
                  .attr("target", "_blank")
                  .attr("rel", "noreferrer")
                  .children("Settings > API > New OAuth application"),
                ". Name it (people will mention it, for example Farstep) and paste the callback URL below.",
              ),
              h.li.children(
                "Turn on Webhooks, paste the webhook URL, and tick Agent session events (and App events, so revoking it reaches Farstep).",
              ),
              h.li.children(
                "Create the app, then paste its client ID, client secret and webhook signing secret here.",
              ),
            ),
          h.div
            .class("github-form")
            .children(
              pasteRow(h, "Callback URL", status.callbackUrl),
              pasteRow(h, "Webhook URL", status.webhookUrl),
            ),
          h.form
            .class("github-form")
            .on("submit", Message.Saved(), { preventDefault: true })
            .children(
              h.label.class("field").children(
                h.span.class("field-label small").children("Client ID"),
                h.input
                  .class("mono")
                  .attr("autocomplete", "off")
                  .attr("aria-label", "Client ID")
                  .value(model.clientId)
                  .on("input", ({ value }) => Message.ChangedClientId({ value })),
              ),
              secretField(
                h,
                "Client secret",
                model.clientSecret,
                (value) => Message.ChangedClientSecret({ value }),
                "",
              ),
              secretField(
                h,
                "Webhook signing secret",
                model.webhookSecret,
                (value) => Message.ChangedWebhookSecret({ value }),
                "lin_wh_… (optional)",
              ),
              h.div
                .class("button-row")
                .children(
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(h.isRunning(SaveLinearApp))
                    .children("Save app"),
                  model.editing
                    ? h.button
                        .class("button button-quiet")
                        .attr("type", "button")
                        .on("click", Message.CancelledEdit())
                        .children("Cancel")
                    : null,
                ),
            ),
        );

      /** The deployment moved to a new domain since the app was saved: Linear still names the old one. */
      const moved = (status: LinearStatus) =>
        status.appWebhookUrl === null || status.appWebhookUrl === status.webhookUrl
          ? null
          : h.div
              .class("github-next")
              .attr("role", "status")
              .children(
                h.p.children(
                  `Farstep has a new address. Linear still sends webhooks to ${status.appWebhookUrl}. In Linear, open Settings > API, edit this app, and paste these as its callback URL and webhook URL.`,
                ),
                pasteRow(h, "Callback URL", status.callbackUrl),
                pasteRow(h, "Webhook URL", status.webhookUrl),
                h.div
                  .class("button-row")
                  .children(
                    h.button
                      .class("button button-primary")
                      .attr("type", "button")
                      .disabled(h.isRunning(MovedLinearApp))
                      .on("click", Message.ClickedMoved())
                      .children("I changed them"),
                  ),
              );

      const signIn = () =>
        h.div
          .class("github-next")
          .children(
            h.p.children(
              "Approve the app in Linear. It joins the workspace as its own user: agents act as it, and people can mention it or delegate issues to it.",
            ),
            h.div
              .class("button-row")
              .children(
                model.startUrl === null
                  ? h.button
                      .class("button button-primary")
                      .attr("type", "button")
                      .disabled(h.isRunning(StartLinearSignIn))
                      .on("click", Message.ClickedConnect())
                      .children("Connect Linear")
                  : external(h, model.startUrl, "Continue in Linear", true),
                h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .on("click", Message.ClickedEdit())
                  .children("Change app"),
              ),
          );

      const projectPicker = (status: LinearStatus, projects: ReadonlyArray<Project>) =>
        h.label.class("field linear-project").children(
          h.span.class("field-label small").children("Mentions and delegations start threads in"),
          h.select
            .attr("aria-label", "Project for Linear requests")
            .on("change", ({ value }) => Message.PickedProject({ value }))
            .children(
              h.option
                .key("")
                .attr("value", "")
                .selected(status.projectId === null)
                .children("The first project"),
              projects.map((project) =>
                h.option
                  .key(project.id)
                  .attr("value", project.id)
                  .selected(project.id === status.projectId)
                  .children(project.name),
              ),
            ),
        );

      const connected = (status: LinearStatus) => {
        const workspace = status.workspace;

        if (workspace === null) return null;

        const projects = AsyncResult.match(h.queries.projects, {
          onInitial: () => [],
          onFailure: () => [],
          onSuccess: ({ value }) => value,
        });

        return h.div
          .class("setting")
          .children(
            h.div
              .class("setting-head")
              .children(
                h.div.children(
                  h.h3.class("setting-title").children(workspace.name),
                  h.p
                    .class("setting-sub")
                    .children(
                      `Agents act as ${workspace.appUserName}. `,
                      !status.webhooks
                        ? "Webhooks are off: add the signing secret to start threads from Linear."
                        : status.lastEventAt === null
                          ? "No webhook events yet."
                          : `Last webhook event ${ago(status.lastEventAt, now) === "now" ? "just now" : `${ago(status.lastEventAt, now)} ago`}.`,
                    ),
                ),
                h.div
                  .class("button-row")
                  .children(
                    external(
                      h,
                      `https://linear.app/${encodeURIComponent(workspace.urlKey)}`,
                      "Open",
                    ),
                  ),
              ),
            status.webhooks ? projectPicker(status, projects) : null,
            h.div
              .class("button-row")
              .children(
                h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .on("click", Message.ClickedEdit())
                  .children("Change app"),
                model.confirmRemove
                  ? h.span
                      .class("github-remove")
                      .children(
                        h.span.children("Disconnect Linear?"),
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
          );
      };

      const body = AsyncResult.match(h.queries.linear, {
        onInitial: () => h.p.class("page-loading").children("Loading"),
        onFailure: () => h.p.class("bad").children("Could not load the Linear integration."),
        onSuccess: ({ value }) =>
          value.clientId === null || model.editing
            ? appForm(value)
            : [moved(value), value.workspace === null ? signIn() : connected(value)],
      });

      return h.div
        .class("setting")
        .children(
          h.div
            .class("models-head")
            .children(
              h.span.class("mono-tile").attr("aria-hidden", "true").children("LN"),
              h.div.children(
                h.h2.class("setting-title").children("Linear"),
                h.p
                  .class("setting-sub")
                  .children(
                    "Issues, projects and comments through Linear's MCP server. Mention the app or delegate an issue to it to start a thread.",
                  ),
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
                "Tokens never enter a workspace: the MCP gateway and the network proxy add them. Agent controls decide whether agents may read or change Linear.",
              ),
            ),
        );
    },
  })
  .pipe(
    Component.provide([
      GetLinear.layer,
      ListProjects.layer,
      SaveLinearApp.layer,
      StartLinearSignIn.layer,
      SetLinearProject.layer,
      MovedLinearApp.layer,
      ForgetLinear.layer,
    ]),
  );
