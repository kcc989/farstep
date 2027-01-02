import { McpConnectionId } from "@farstep/contract/Ids";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { isMcpName, type McpConnection, mcpNameProblem } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  AddMcpConnection,
  CheckMcpConnection,
  FollowMcpSignIn,
  ListMcpConnections,
  RemoveMcpConnection,
  StartMcpSignIn,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import * as Session from "../client/Session.ts";
import { Dropdown } from "./Dropdown.ts";

/** auto: open servers, and sign-in in the browser. client and app: an OAuth client the owner made. */
const Access = Schema.Literals(["auto", "token", "client", "app"]);

type Access = typeof Access.Type;

const ACCESS: ReadonlyArray<{
  readonly value: Access;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    value: "auto",
    label: "Detect automatically",
    hint: "Farstep checks the URL and offers OAuth sign-in if the server requires it.",
  },
  {
    value: "token",
    label: "Token",
    hint: "The gateway sends it as a bearer token. It never reaches a thread.",
  },
  {
    value: "client",
    label: "Sign in with my own OAuth app",
    hint: "For a provider that lets no new apps register. Give it this redirect address:",
  },
  {
    value: "app",
    label: "App credentials, no person",
    hint: "The app signs in as itself (client credentials). Nobody has to sign in.",
  },
];

const Message = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClickedReplace: { name: Schema.String, url: Schema.String, access: Access },
  ClosedForm: {},
  ChangedField: {
    field: Schema.Literals(["name", "url", "token", "clientId", "clientSecret"]),
    value: Schema.String,
  },
  ChangedAccess: { value: Schema.String },
  Submitted: {},
  ClickedRemove: { id: Schema.String },
  ClickedCheck: { id: Schema.String },
  ClickedSignIn: { id: Schema.String },
  GotSignInUrl: { id: Schema.String, url: Schema.String, attempt: Schema.String },
  Follow: { cancel: Schema.Boolean },
  Followed: { attempt: Schema.String, done: Schema.Boolean, error: Schema.NullOr(Schema.String) },
  Added: { login: Schema.NullOr(Schema.String) },
  Saved: { ok: Schema.Boolean },
  Failed: { message: Schema.String },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Form = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  token: Schema.String,
  access: Access,
  clientId: Schema.String,
  clientSecret: Schema.String,
  replacing: Schema.Boolean,
});

const emptyForm: typeof Form.Type = {
  name: "",
  url: "",
  token: "",
  access: "auto",
  clientId: "",
  clientSecret: "",
  replacing: false,
};

/** Mono caps monogram from the connection name: never a logo. */
export const monogram = (name: string) =>
  name
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 2)
    .toUpperCase() || "MC";

export const shortUrl = (url: string) => url.replace(/^https?:\/\//, "");

const SignIn = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  attempt: Schema.String,
  started: Schema.Number,
  checked: Schema.NullOr(Schema.Number),
});

const reload = Command.make("farstep/ReloadMcp", {}, () => ListMcpConnections.invalidate());

const begin = (id: string) =>
  StartMcpSignIn.make({ connectionId: McpConnectionId.make(id) }).pipe(
    Command.match({
      onSuccess: ({ url, attempt }) => Message.GotSignInUrl({ id, url, attempt: attempt ?? "" }),
      onFailure: (error) =>
        Message.Failed({ message: messageOf(error, "Sign-in could not start") }),
    }),
  );

/** The server's message when it sent one, else a plain fallback. */
const messageOf = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

const TOOLS_SHOWN = 8;

export const statusText = (connection: McpConnection) => {
  if (connection.status === "pending") return "Needs sign-in";

  if (connection.status === "expired") return "Paused";

  const count = connection.tools?.length ?? 0;

  return count === 0 ? "Connected" : `${count} ${count === 1 ? "tool" : "tools"}`;
};

const row = (h: H, connection: McpConnection, signIn: typeof SignIn.Type | null) => {
  const needsYou = connection.status !== "active";
  const app = connection.app === true;
  const oauth = connection.auth === "oauth" && !app;
  const tools = connection.tools ?? [];
  const signingIn = signIn !== null && signIn.id === connection.id;

  const primary = !needsYou
    ? null
    : oauth
      ? h.button
          .class("button button-primary")
          .disabled(h.isRunning(StartMcpSignIn))
          .on("click", Message.ClickedSignIn({ id: connection.id }))
          .children(connection.status === "pending" ? "Sign in" : "Sign in again")
      : h.button
          .class("button button-primary")
          .on(
            "click",
            Message.ClickedReplace({
              name: connection.name,
              url: connection.url,
              access: app ? "app" : "token",
            }),
          )
          .children(app ? "Replace credentials" : "Replace token");

  return h.div
    .key(connection.id)
    .class("mcp-row", needsYou && "needs-you")
    .children(
      h.span.class("mono-tile").attr("aria-hidden", "true").children(monogram(connection.name)),
      h.div
        .class("mcp-name")
        .children(
          h.div.class("mcp-title").children(connection.name),
          h.div.class("mcp-url mono").children(shortUrl(connection.url)),
        ),
      h.span
        .class("mcp-status", needsYou && "signal")
        .children(h.span.class("status-dot"), statusText(connection)),
      signingIn
        ? null
        : h.div.class("button-row").children(
            primary,
            h.button
              .class("button")
              .disabled(h.isRunning(CheckMcpConnection))
              .on("click", Message.ClickedCheck({ id: connection.id }))
              .children("Check"),
            needsYou
              ? null
              : oauth
                ? h.button
                    .class("button")
                    .disabled(h.isRunning(StartMcpSignIn))
                    .on("click", Message.ClickedSignIn({ id: connection.id }))
                    .children("Sign in again")
                : h.button
                    .class("button")
                    .on(
                      "click",
                      Message.ClickedReplace({
                        name: connection.name,
                        url: connection.url,
                        access: app ? "app" : "token",
                      }),
                    )
                    .children(app ? "Change credentials" : "Change token"),
            h.button
              .class("button button-quiet")
              .on("click", Message.ClickedRemove({ id: connection.id }))
              .children("Remove"),
          ),
      connection.error === undefined || connection.error === null
        ? null
        : h.p.class("mcp-detail bad").attr("role", "alert").children(connection.error),
      !signingIn
        ? null
        : h.div.class("mcp-detail mcp-signin").children(
            h.span.children(
              "Finish OAuth sign-in in your browser. This connection updates automatically.",
            ),
            h.div.class("button-row").children(
              h.a
                .class("button button-primary")
                .attr("href", signIn.url)
                .attr("target", "_blank")
                .attr("rel", "noreferrer")
                .children("Open sign-in page"),
              h.button
                .class("button button-quiet")
                .on("click", Message.Follow({ cancel: true }))
                .children("Cancel"),
            ),
          ),
      tools.length === 0 || needsYou
        ? null
        : h.div
            .class("mcp-detail mcp-tools")
            .children(
              ...tools
                .slice(0, TOOLS_SHOWN)
                .map((tool) => h.span.class("mcp-tool mono").children(tool)),
              tools.length > TOOLS_SHOWN
                ? h.span.class("mcp-tool more").children(`+${tools.length - TOOLS_SHOWN}`)
                : null,
            ),
    );
};

const secretField = (
  h: H,
  label: string,
  field: "token" | "clientSecret",
  value: string,
  placeholder: string,
) =>
  h.label.class("field").children(
    h.span.class("field-label").children(label),
    h.input
      .attr("type", "password")
      .attr("autocomplete", "off")
      .attr("placeholder", placeholder)
      .value(value)
      .on("input", (event) => Message.ChangedField({ field, value: event.value })),
  );

const form = (h: H, draft: typeof Form.Type, notice: string | null) =>
  h.form
    .class("mcp-form")
    .on("submit", Message.Submitted(), { preventDefault: true })
    .children(
      h.div.class("field-pair").children(
        h.label.class("field").children(
          h.span.class("field-label").children("Name"),
          h.input
            .class("mono")
            .attr("placeholder", "my-server")
            .attr("readonly", draft.replacing ? "readonly" : undefined)
            .value(draft.name)
            .on("input", ({ value }) => Message.ChangedField({ field: "name", value })),
        ),
        h.label.class("field").children(
          h.span.class("field-label").children("Server URL"),
          h.input
            .class("mono")
            .attr("placeholder", "https://mcp.example.com/mcp")
            .value(draft.url)
            .on("input", ({ value }) => Message.ChangedField({ field: "url", value })),
        ),
      ),
      h.label.class("field").children(
        h.span.class("field-label").children("Access"),
        Dropdown(h, {
          key: "access",
          props: {
            label: "Access",
            options: ACCESS.map((item) => ({ value: item.value, label: item.label })),
            value: draft.access,
          },
          onEmit: { Picked: ({ value }) => Message.ChangedAccess({ value }) },
        }),
        h.span
          .class("field-hint")
          .children(ACCESS.find((item) => item.value === draft.access)?.hint ?? ""),
        draft.access === "client"
          ? h.span.class("field-hint mono").children(`${Session.sandboxUrl()}/mcp/callback`)
          : null,
      ),
      draft.access !== "token" ? null : secretField(h, "Token", "token", draft.token, ""),
      draft.access !== "client" && draft.access !== "app"
        ? null
        : h.div.class("field-pair").children(
            h.label.class("field").children(
              h.span.class("field-label").children("Client ID"),
              h.input
                .class("mono")
                .attr("autocomplete", "off")
                .value(draft.clientId)
                .on("input", ({ value }) => Message.ChangedField({ field: "clientId", value })),
            ),
            secretField(
              h,
              "Client secret",
              "clientSecret",
              draft.clientSecret,
              draft.access === "client" ? "Empty if the app has none" : "",
            ),
          ),
      h.div.class("button-row end").children(
        notice === null ? null : h.span.class("save-notice").children(notice),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.ClosedForm())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(h.isRunning(AddMcpConnection))
          .children(
            h.isRunning(AddMcpConnection)
              ? "Connecting…"
              : draft.replacing
                ? "Save"
                : "Add connection",
          ),
      ),
    );

export const McpPage = Html.component({
  name: "McpPage",
  model: Schema.Struct({
    open: Schema.Boolean,
    form: Form,
    notice: Schema.NullOr(Schema.String),
    signIn: Schema.NullOr(SignIn),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    connections: { query: ListMcpConnections, args: () => ({}) },
  },
})
  .make({
    init: () => ({ open: false, form: emptyForm, notice: null, signIn: null, error: null }),
    update: {
      ClickedAdd: ($) => $.evolve({ open: true, form: emptyForm, notice: null }),
      ClickedReplace: ($, { name, url, access }) =>
        $.evolve({
          open: true,
          form: { ...emptyForm, name, url, access, replacing: true },
          notice: null,
        }),
      ChangedAccess: ($, { value }) =>
        $.evolve({
          form: (draft) => ({
            ...draft,
            access: ACCESS.find((item) => item.value === value)?.value ?? "auto",
          }),
        }),
      ClosedForm: ($) => $.evolve({ open: false, notice: null }),
      ChangedField: ($, { field, value }) =>
        $.evolve({ form: (draft) => ({ ...draft, [field]: value }) }),
      Submitted: ($) => {
        const name = $.model.form.name.trim();
        const url = $.model.form.url.trim();

        if (!isMcpName(name)) return $.evolve({ notice: mcpNameProblem });

        if (!url.startsWith("https://") || !URL.canParse(url))
          return $.evolve({ notice: "Use an HTTPS server URL." });

        const { access } = $.model.form;
        const token = $.model.form.token.trim();
        const id = $.model.form.clientId.trim();
        const secret = $.model.form.clientSecret.trim();

        if (access === "token" && token === "") return $.evolve({ notice: "Enter the token." });

        if ((access === "client" || access === "app") && id === "")
          return $.evolve({ notice: "Enter the client ID." });

        if (access === "app" && secret === "")
          return $.evolve({ notice: "Enter the client secret." });

        return $.evolve({ notice: null }).run(
          AddMcpConnection.make({
            name,
            url,
            token: access === "token" ? token : "",
            client:
              access === "client" || access === "app"
                ? { id, secret, signIn: access === "app" ? "app" : "person" }
                : undefined,
          }).pipe(
            Command.match({
              onSuccess: (list) => {
                const added = list.find((item) => item.name === name);

                const login =
                  added?.status === "pending" &&
                  added.auth === "oauth" &&
                  !added.app &&
                  !added.error;

                return Message.Added({ login: login ? added.id : null });
              },
              onFailure: (error) => Message.Failed({ message: messageOf(error, "Could not save") }),
            }),
          ),
        );
      },
      ClickedRemove: ($, { id }) =>
        $.run(
          RemoveMcpConnection.make({
            connectionId: McpConnectionId.make(id),
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: () => Message.Saved({ ok: false }),
            }),
          ),
        ),
      ClickedCheck: ($, { id }) =>
        $.evolve({ error: null }).run(
          CheckMcpConnection.make({
            connectionId: McpConnectionId.make(id),
          }).pipe(
            Command.match({
              onSuccess: () => Message.Saved({ ok: true }),
              onFailure: (error) => Message.Failed({ message: messageOf(error, "Check failed") }),
            }),
          ),
        ),
      Added: ($, { login }) => {
        const saved = $.evolve({ open: false, form: emptyForm, notice: null, error: null });

        return login === null ? saved : saved.run(begin(login));
      },
      ClickedSignIn: ($, { id }) => $.evolve({ error: null }).run(begin(id)),
      GotSignInUrl: ($, { id, url, attempt }) => {
        const list = AsyncResult.getOrElse($.queries.connections, () => []);
        const checked = list.find((item) => item.id === id)?.checkedAt ?? null;

        return $.evolve({ signIn: { id, url, attempt, started: Date.now(), checked } });
      },
      Follow: ($, { cancel }) => {
        if ($.model.signIn === null) return $;
        const { id, attempt, checked, started } = $.model.signIn;

        // Older deployments return just a URL. Their callback still updates checkedAt.
        if (!attempt) {
          const list = AsyncResult.getOrElse($.queries.connections, () => []);
          const current = list.find((item) => item.id === id);

          return cancel ||
            Date.now() - started >= 900_000 ||
            (current?.checkedAt ?? null) !== checked
            ? $.evolve({ signIn: null })
            : $.run(reload.make({}).pipe(Command.asNoop));
        }

        return $.run(
          FollowMcpSignIn.make({ connectionId: McpConnectionId.make(id), attempt, cancel }).pipe(
            Command.match({
              onSuccess: ({ done, error }) => Message.Followed({ attempt, done, error }),
              onFailure: () =>
                Message.Followed({
                  attempt,
                  done: true,
                  error: "Could not follow sign-in. Check the connection.",
                }),
            }),
          ),
        );
      },
      Followed: ($, { attempt, done, error }) =>
        done && $.model.signIn?.attempt === attempt
          ? $.evolve({ signIn: null, error }).run(reload.make({}).pipe(Command.asNoop))
          : $,
      Saved: ($, { ok }) =>
        ok
          ? $.evolve({ open: false, form: emptyForm, notice: null, error: null })
          : $.evolve({ notice: "Could not save" }),
      Failed: ($, { message }) =>
        $.model.open ? $.evolve({ notice: message }) : $.evolve({ error: message }),
    },
    subscriptions: ({ model }) => [
      model.signIn !== null &&
        Subscription.make(
          "mcp-sign-in",
          Stream.tick("2 seconds").pipe(
            Stream.drop(1),
            Stream.as(Message.Follow({ cancel: false })),
          ),
        ),
    ],
    view: (h, model) => {
      const connections = AsyncResult.getOrElse(
        h.queries.connections,
        (): ReadonlyArray<McpConnection> => [],
      );

      const loading = AsyncResult.isInitial(h.queries.connections);

      return h.div
        .class("plug-part")
        .children(
          h.div
            .class("setting-head")
            .children(
              h.h2.class("setting-title").children("MCP connections"),
              model.open
                ? null
                : h.button
                    .class("button button-primary")
                    .on("click", Message.ClickedAdd())
                    .children("Add connection"),
            ),
          h.p
            .class("setting-sub")
            .children(
              "Yours, with your sign-ins. Each project uses all of them, or only what you choose for it.",
            ),
          model.open ? form(h, model.form, model.notice) : null,
          model.error === null
            ? null
            : h.p.class("mcp-error bad").attr("role", "alert").children(model.error),
          connections.length === 0
            ? loading
              ? h.p.class("setting-sub").children("Loading")
              : model.open
                ? null
                : h.div
                    .class("empty")
                    .children(
                      h.h2.children("No connections yet"),
                      h.p.children(
                        "Add an MCP server, such as Sentry or Notion, and agents can use its tools. If it needs a sign-in, you do it once, here.",
                      ),
                    )
            : h.div
                .class("mcp-list")
                .children(
                  connections
                    .toSorted(
                      (a, b) =>
                        Number(b.id === model.signIn?.id) - Number(a.id === model.signIn?.id),
                    )
                    .map((connection) => row(h, connection, model.signIn)),
                ),
          h.div
            .class("lock-note")
            .children(
              icon(h, "lock", 15),
              h.span.children(
                "Tokens stay outside the workspace. Threads reach each server through a gateway address with no token in it.",
              ),
            ),
        );
    },
  })
  .pipe(
    Component.provide([
      ListMcpConnections.layer,
      AddMcpConnection.layer,
      RemoveMcpConnection.layer,
      CheckMcpConnection.layer,
      StartMcpSignIn.layer,
      FollowMcpSignIn.layer,
    ]),
  );
