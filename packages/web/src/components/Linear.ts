import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { credentialProblem, type LinearStatus } from "@farstep/contract/Linear";
import type { Project } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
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
import { serviceButton, serviceDialog, serviceLogo, settingsRow } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";
import { Dropdown } from "./Dropdown.ts";
import { CHECK_CONNECTION, TryAgain, lastGood } from "./LoadFailed.ts";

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
  ClickedOpen: {},
  ClickedClose: {},
  /** The app exists in Linear: its keys come next. */
  ClickedMade: {},
  ClickedBack: {},
  Copied: { text: Schema.String },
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

const CopyText = Command.make(
  "farstep/CopyLinearText",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

/** A value to paste into Linear's form. */
const pasteRow = (h: H, label: string, value: string) =>
  h.div
    .key(label)
    .class("field")
    .children(
      h.span.class("field-label small").children(label),
      h.div.class("token-row").children(
        h.code.class("token").attr("title", value).children(value),
        h.button
          .class("button")
          .attr("type", "button")
          .attr("aria-label", `Copy ${label.toLowerCase()}`)
          .on("click", Message.Copied({ text: value }))
          .children("Copy"),
      ),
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

/** Settings > Tools > Linear: the OAuth app agents act as. */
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
    /** The Linear window is open. */
    open: Schema.Boolean,
    /** The app is made in Linear, so the window asks for its keys. */
    made: Schema.Boolean,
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
      open: false,
      made: false,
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
      ClickedOpen: ($) => $.evolve({ open: true, notice: null }),
      ClickedClose: ($) =>
        $.evolve({
          open: false,
          editing: false,
          confirmRemove: false,
          startUrl: null,
          clientSecret: "",
          webhookSecret: "",
        }),
      ClickedMade: ($) => $.evolve({ made: true }),
      ClickedBack: ($) => $.evolve({ made: false, notice: null }),
      Copied: ($, { text }) => $.run(CopyText.make({ text }).pipe(Command.asNoop)),
    },
    view: (h, model) => {
      const now = Date.now();

      const makeApp = (status: LinearStatus) =>
        h.div
          .class("setting")
          .children(
            h.p
              .class("st-dialog-text")
              .children(
                "Linear opens its form for a new app. Name it Farstep, or what people will mention. Paste these two addresses, turn on Webhooks, and tick Agent session events and App events.",
              ),
            pasteRow(h, "Callback URL", status.callbackUrl),
            pasteRow(h, "Webhook URL", status.webhookUrl),
            h.div
              .class("button-row")
              .children(
                external(h, NEW_APP_URL, "Open Linear", true),
                h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .on("click", Message.ClickedMade())
                  .children("I made the app"),
              ),
          );

      const keysForm = () =>
        h.div.class("setting").children(
          h.p
            .class("st-dialog-text")
            .children("Linear shows these on the page of the app that you made."),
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
              h.div.class("button-row").children(
                h.button
                  .class("button button-primary")
                  .attr("type", "submit")
                  .disabled(h.isRunning(SaveLinearApp))
                  .children("Save app"),
                h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .on("click", model.editing ? Message.CancelledEdit() : Message.ClickedBack())
                  .children(model.editing ? "Cancel" : "Back"),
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
          .class("setting")
          .children(
            h.p
              .class("st-dialog-text")
              .children(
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
          Dropdown(h, {
            key: "project",
            props: {
              label: "Project for Linear requests",
              options: [
                { value: "", label: "The first project" },
                ...projects.map((project) => ({ value: project.id, label: project.name })),
              ],
              value: status.projectId ?? "",
            },
            onEmit: { Picked: ({ value }) => Message.PickedProject({ value }) },
          }),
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

      const status = AsyncResult.getOrElse(h.queries.linear, () => null);
      const workspace = status?.workspace ?? null;

      const sub = () => {
        if (AsyncResult.isFailure(lastGood(h.queries.linear)))
          return `Linear did not load. ${CHECK_CONNECTION}`;

        if (status === null) return "Loading";

        if (status.clientId === null) return "Give an issue to Farstep, and a thread starts on it.";

        return workspace === null
          ? "One step left: approve the app in Linear."
          : `Connected to ${workspace.name}. Agents act as ${workspace.appUserName}.`;
      };

      /** Make the app, paste its keys, approve it. A connected Linear has no steps. */
      const step = (value: LinearStatus) => {
        if (value.clientId === null) return model.made ? 2 : 1;

        if (model.editing) return value.workspace === null ? 2 : null;

        return value.workspace === null ? 3 : null;
      };

      const titles = {
        1: "Create the app in Linear",
        2: "Paste its keys",
        3: "Approve it",
      } as const;

      const window = (value: LinearStatus) => {
        const at = step(value);

        const body = () => {
          if (value.clientId === null) return model.made ? keysForm() : makeApp(value);

          if (model.editing) return keysForm();

          return value.workspace === null ? signIn() : connected(value);
        };

        return serviceDialog(
          h,
          {
            service: "linear",
            title: at === null ? "Linear" : "Connect Linear",
            progress: at === null ? null : { step: at, of: 3 },
            close: Message.ClickedClose(),
          },
          at === null ? null : h.h3.class("st-title").children(titles[at]),
          model.notice === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(model.notice),
          model.editing ? null : moved(value),
          body(),
          h.p
            .class("st-note")
            .children("Agents never see these keys. Farstep adds them to each Linear request."),
        );
      };

      return h.div
        .class("st-item")
        .children(
          settingsRow(
            h,
            { label: "Linear", sub: sub(), lead: serviceLogo(h, "linear") },
            status === null
              ? AsyncResult.isFailure(lastGood(h.queries.linear))
                ? TryAgain(h, { key: "again", props: {} })
                : null
              : serviceButton(
                  h,
                  "Linear",
                  status.clientId === null ? "Connect" : workspace === null ? "Finish" : "Manage",
                  Message.ClickedOpen(),
                ),
          ),
          model.open && status !== null ? window(status) : null,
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
