import { ListProjects, NoteTimeZone } from "./client/Rpc.ts";
import { ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html, type HtmlKeyboard, HtmlSubscription } from "effect/ui/html";
import { NotificationFeed } from "./client/Feeds.ts";
import { SaveApiUrl, SessionState, UseToken, apiUrl } from "./client/Session.ts";
import {
  LoadSignIn,
  MagicLink,
  PasskeySignIn,
  ProviderSignIn,
  StartSession,
  carryUrl,
} from "./client/SignIn.ts";
import { AuthConfig, OAuthProvider } from "@farstep/contract/User";
import { ChatPage, NewChatPage, ProjectPage, ProjectsPage } from "./components/Pages.ts";
import { InboxPage } from "./components/Inbox.ts";
import { SearchPalette } from "./components/Search.ts";
import { Press, Pressed } from "./client/Shortcuts.ts";
import {
  ThreadPage,
  ArtifactPage,
  ChecksPage,
  PluginsPage,
  RunsPage,
  SharedPage,
  WelcomePage,
  NewProjectDialog,
  AccountSettingsWindow,
  ProjectSettingsWindow,
  untilLoaded,
  untilOpened,
} from "./components/Lazy.ts";
import { Sidebar } from "./components/Sidebar.ts";
import { SignInOnPage } from "./components/SignInOn.ts";
import { accountSettingsOf, AppRoute, focusOf, pluginsOf, projectSettingsOf } from "./routes.ts";
import { resizer } from "./ui/Resizer.ts";
import { icon, mark } from "./ui/Icons.ts";

const Session = Schema.Union([Schema.Literal("checking"), SessionState]);

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  NotedTimeZone: {},
  CheckedSession: { session: SessionState, notice: Schema.NullOr(Schema.String) },
  LoadedSignIn: { config: AuthConfig },
  ClickedPasskey: {},
  ChangedEmail: { value: Schema.String },
  SubmittedEmail: {},
  ClickedProvider: { provider: OAuthProvider },
  SignInFinished: { error: Schema.NullOr(Schema.String), sent: Schema.Boolean },
  ToggledTokenForm: {},
  LeftForProvider: {},
  ToggledDrawer: {},
  ClosedDrawer: {},
  ToggledCollapsed: {},
  OpenedSearch: {},
  ClosedWindow: {},
  Navigated: {},
  ClosedSearch: {},
  ToggledKeys: {},
  OpenedBeside: {
    projectId: Schema.String,
    threadId: Schema.String,
    /** Its changes open with it. */
    changes: Schema.optionalKey(Schema.Boolean),
    /** Of a thread that changed several repositories: the one whose changes open. */
    repository: Schema.optionalKey(Schema.NullOr(Schema.String)),
    change: Schema.optionalKey(Schema.NullOr(Schema.String)),
    /** Of a reviewer: the run that opens. */
    run: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    /** Open it anew when it is there already: at its end, with the message box ready. */
    anew: Schema.optionalKey(Schema.Boolean),
  },
  ClosedBeside: {},
  DeletedThread: { threadId: Schema.String },
  PressedKey: { what: Pressed },
  ChangedToken: { value: Schema.String },
  SubmittedToken: {},
  CheckedToken: { ok: Schema.Boolean },
  ClickedRetry: {},
  ChangedServer: { value: Schema.String },
  SubmittedServer: {},
});

const checkSession = StartSession.make().pipe(
  Command.map(({ session, notice }) => AppMessage.CheckedSession({ session, notice })),
);

const noteTimeZone = () =>
  NoteTimeZone.make({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }).pipe(
    Command.match({
      onSuccess: () => AppMessage.NotedTimeZone(),
      // The next start of the app tells it again.
      onFailure: () => AppMessage.NotedTimeZone(),
    }),
  );

const showChats = Press.make({ what: "chats" }).pipe(Command.asNoop);

const loadSignIn = LoadSignIn.make().pipe(
  Command.map((config) => AppMessage.LoadedSignIn({ config })),
);

const providerLabel: Record<OAuthProvider, string> = { github: "GitHub", google: "Google" };

/**
 * A thread stands beside the inbox, which is of all projects, or beside a chat of its own project
 * that is not the thread itself.
 */
const besideFits = (
  route: AppRoute,
  beside: { readonly projectId: string; readonly threadId: string },
) =>
  AppRoute.guards.Inbox(route) ||
  (AppRoute.guards.Project(route) && route.params.projectId === beside.projectId) ||
  (AppRoute.guards.Thread(route) &&
    route.params.projectId === beside.projectId &&
    route.params.threadId !== beside.threadId);

/** A key that presses a control of the page, also while the person types. */
const pressed = (
  what: typeof Pressed.Type,
  key: Omit<HtmlKeyboard.Shortcut<never>, "message" | "whileTyping">,
) => ({ ...key, whileTyping: true, message: AppMessage.PressedKey({ what }) });

const Navigation = Router.navigable(AppRoute);

const isNewProject = (route: AppRoute) => AppRoute.guards.NewProject(route);

/** New project and all settings are windows: they stand over the page before them. */
const isWindow = (route: AppRoute) =>
  isNewProject(route) || projectSettingsOf(route) !== null || accountSettingsOf(route) !== null;

/** The page under a window opened by its address. */
const pageUnder = (route: AppRoute): AppRoute => {
  const settings = projectSettingsOf(route);

  if (settings !== null) return AppRoute.Project({ params: { projectId: settings.projectId } });

  if (accountSettingsOf(route) !== null) return AppRoute.Home({});

  return isNewProject(route) ? AppRoute.Projects({}) : route;
};

/** A shared link is for visitors: it never checks, claims or asks for the owner token. */
const isShared = (route: AppRoute) => AppRoute.guards.Shared(route);

/** The web client: session gate, then the sidebar and the routed page. */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    /** The page shown: the route, or the page under a window. */
    shown: AppRoute,
    session: Session,
    drawer: Schema.Boolean,
    collapsed: Schema.Boolean,
    search: Schema.Boolean,
    /** A second thread, shown beside the page. */
    beside: Schema.NullOr(
      Schema.Struct({
        projectId: Schema.String,
        threadId: Schema.String,
        changes: Schema.Boolean,
        repository: Schema.NullOr(Schema.String),
        change: Schema.NullOr(Schema.String),
        run: Schema.NullOr(Schema.Number),
        /** When it opened, if a press opens it anew. */
        openedAt: Schema.NullOr(Schema.Number),
      }),
    ),
    token: Schema.String,
    tokenError: Schema.NullOr(Schema.String),
    server: Schema.String,
    /** What the sign-in page offers, once loaded. */
    signIn: Schema.NullOr(AuthConfig),
    email: Schema.String,
    /** A sign-in problem or "check your email", shown on the sign-in page. */
    notice: Schema.NullOr(Schema.String),
    tokenForm: Schema.Boolean,
  }),
  message: AppMessage,
  queries: {
    // Read for what it does: each event becomes a system notification.
    notifications: {
      query: NotificationFeed,
      args: ({ model }) => (model.session === "ready" ? {} : undefined),
    },
    // On a phone the sidebar is closed, so its button says that something waits.
    projects: {
      query: ListProjects,
      args: ({ model }) => (model.session === "ready" ? {} : undefined),
    },
  },
})
  .make({
    init: ($) => {
      const next = $.set({
        route: $.props.route,
        shown: pageUnder($.props.route),
        session: "checking",
        drawer: false,
        collapsed: false,
        search: false,
        beside: null,
        token: "",
        tokenError: null,
        server: apiUrl(),
        signIn: null,
        email: "",
        notice: null,
        tokenForm: false,
      });

      return isShared($.props.route) ? next : next.run(checkSession);
    },
    update: {
      ChangedRoute: ($, { route }) => {
        const { beside } = $.model;

        if (isWindow(route)) return $.evolve({ route, drawer: false, search: false });

        // The page now shows the thread that was beside it, or is no place for one.
        const keeps = beside !== null && besideFits(route, beside);

        const next = $.evolve({
          route,
          shown: route,
          drawer: false,
          search: false,
          beside: keeps ? beside : null,
          // An artifact of the thread beside it, in full screen, would hide the page.
        }).run(showChats);

        // Leaving a shared link for the app: check the session it skipped.
        return isShared($.model.route) && !isShared(route) && $.model.session === "checking"
          ? next.run(checkSession)
          : next;
      },
      OpenedSearch: ($) => $.evolve({ search: true, drawer: false }),
      OpenedBeside: ($, beside) =>
        $.evolve({
          drawer: false,
          // The page can show that thread already.
          beside:
            AppRoute.guards.Thread($.model.shown) &&
            $.model.shown.params.threadId === beside.threadId
              ? null
              : {
                  projectId: beside.projectId,
                  threadId: beside.threadId,
                  changes: beside.changes === true,
                  repository: beside.repository ?? null,
                  change: beside.change ?? null,
                  run: beside.run ?? null,
                  openedAt: beside.anew === true ? Date.now() : null,
                },
        }),
      ClosedBeside: ($) => $.evolve({ beside: null }),
      DeletedThread: ($, { threadId }) =>
        $.evolve({ beside: (beside) => (beside?.threadId === threadId ? null : beside) }),
      ToggledKeys: ($) => {
        const { route, shown } = $.model;
        const next = $.evolve({ search: false });
        const navigated = Command.map(() => AppMessage.Navigated());

        if (AppRoute.guards.Shortcuts(route))
          return next.run(Router.replace(AppRoute, shown).pipe(navigated));

        if (accountSettingsOf(route) !== null)
          return next.run(Navigation.Shortcuts.replace({}).pipe(navigated));

        // Another window can hold a form that is not saved: it stays.
        return isWindow(route) ? $.model : next.run(Navigation.Shortcuts.push({}).pipe(navigated));
      },
      PressedKey: ($, { what }) => $.run(Press.make({ what }).pipe(Command.asNoop)),
      // Back to the page under the window. Opened by its address, there is none in the history.
      ClosedWindow: ($) =>
        $.run(
          Router.replace(AppRoute, $.model.shown).pipe(Command.map(() => AppMessage.Navigated())),
        ),
      Navigated: ($) => $.model,
      ClosedSearch: ($) => $.evolve({ search: false }),
      ToggledCollapsed: ($) => $.evolve({ collapsed: (value) => !value }),
      CheckedSession: ($, { session, notice }) => {
        const next = $.evolve({ session, notice });

        if (session === "needs-token") return next.run(loadSignIn);

        // Agents use the zone of the device a person used last, unless they set one.
        return session === "ready" ? next.run(noteTimeZone()) : next;
      },
      NotedTimeZone: ($) => $.model,
      LoadedSignIn: ($, { config }) => $.evolve({ signIn: config }),
      ClickedPasskey: ($) =>
        $.evolve({ notice: null }).run(
          PasskeySignIn.make().pipe(
            Command.map((error) => AppMessage.SignInFinished({ error, sent: false })),
          ),
        ),
      ChangedEmail: ($, { value }) => $.evolve({ email: value }),
      SubmittedEmail: ($) =>
        $.model.email.trim() === ""
          ? $.model
          : $.evolve({ notice: null }).run(
              MagicLink.make({ email: $.model.email }).pipe(
                Command.map((error) => AppMessage.SignInFinished({ error, sent: true })),
              ),
            ),
      ClickedProvider: ($, { provider }) =>
        $.evolve({ notice: null }).run(
          ProviderSignIn.make({ provider }).pipe(
            Command.map((error) =>
              error === null
                ? AppMessage.LeftForProvider()
                : AppMessage.SignInFinished({ error, sent: false }),
            ),
          ),
        ),
      SignInFinished: ($, { error, sent }) => {
        if (error !== null) return $.evolve({ notice: error });

        // A magic link waits for the email; a passkey signed this device in.
        return sent
          ? $.evolve({
              notice: `If ${$.model.email.trim()} belongs to someone here, a sign-in link is on its way. It works for 15 minutes.`,
            })
          : $.evolve({ session: "ready", notice: null }).run(noteTimeZone());
      },
      ToggledTokenForm: ($) => $.evolve({ tokenForm: (value) => !value }),
      // The browser is on its way to the provider; nothing changes here.
      LeftForProvider: ($) => $.model,
      ToggledDrawer: ($) => $.evolve({ drawer: (open) => !open }),
      // Also a press on a link of the sidebar, which can lead to the chat under an artifact.
      ClosedDrawer: ($) => $.evolve({ drawer: false }).run(showChats),
      ChangedToken: ($, { value }) => $.evolve({ token: value, tokenError: null }),
      SubmittedToken: ($) =>
        $.model.token.trim() === ""
          ? $.model
          : $.run(
              UseToken.make({
                token: $.model.token,
                claimCode: $.model.session === "unclaimed",
              }).pipe(Command.map((ok) => AppMessage.CheckedToken({ ok }))),
            ),
      CheckedToken: ($, { ok }) =>
        ok
          ? $.evolve({ session: "ready", token: "", tokenError: null }).run(noteTimeZone())
          : $.evolve({
              tokenError:
                $.model.session === "unclaimed"
                  ? "That claim code was not accepted."
                  : "That token was not accepted.",
            }),
      ChangedServer: ($, { value }) => $.evolve({ server: value }),
      SubmittedServer: ($) =>
        $.model.server.trim() === ""
          ? $.model
          : $.run(SaveApiUrl.make({ url: $.model.server }).pipe(Command.asNoop)),
      ClickedRetry: ($) => $.evolve({ session: "checking" }).run(checkSession),
    },
    head: () => [
      Head.title("Farstep"),
      Head.titleTemplate((title) => (title === "Farstep" ? title : `${title} · Farstep`)),
    ],
    subscriptions: ({ model }) => [
      Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
      model.session === "ready" &&
        HtmlSubscription.shortcuts(
          [
            { key: "k", mod: true, whileTyping: true, message: AppMessage.OpenedSearch() },
            { key: "/", mod: true, whileTyping: true, message: AppMessage.ToggledKeys() },
            pressed("model", { key: ".", mod: true, shift: false }),
            pressed("review", { key: "\\", mod: true }),
            pressed("new", { key: "o", mod: true, shift: true }),
            pressed("new", { key: "O", mod: true, shift: true }),
            pressed("previous", { key: "ArrowUp", alt: true }),
            pressed("next", { key: "ArrowDown", alt: true }),
            { ...pressed("close", { key: "Escape" }), whileModal: true },
          ],
          { preventDefault: true },
        ),
    ],
    view: (h, model) => {
      if (AppRoute.guards.Shared(model.route))
        return SharedPage(h, {
          fallback: untilLoaded(h),
          key: `s-${model.route.params.token}`,
          props: { token: model.route.params.token },
        });

      if (model.session === "checking")
        return h.div
          .class("gate")
          .children(h.div.class("gate-card").children(h.p.class("muted").children("Connecting")));

      if (model.session === "offline")
        return h.div.class("gate").children(
          h.div.class("gate-card").children(
            h.h1.children("Can't reach the server"),
            h.p
              .class("muted")
              .children("Check your connection, or enter the server URL of your deployment."),
            h.form
              .class("form")
              .on("submit", AppMessage.SubmittedServer(), { preventDefault: true })
              .children(
                h.input
                  .attr("placeholder", "https://farstep-api-….workers.dev")
                  .attr("aria-label", "Server URL")
                  .value(model.server)
                  .on("input", ({ value }) => AppMessage.ChangedServer({ value })),
                h.div
                  .class("form-actions")
                  .children(
                    h.button
                      .class("button button-primary")
                      .attr("type", "submit")
                      .children("Connect"),
                    h.button
                      .class("button")
                      .attr("type", "button")
                      .on("click", AppMessage.ClickedRetry())
                      .children("Try again"),
                  ),
              ),
          ),
        );

      if (model.session === "unclaimed") {
        return h.div.class("gate").children(
          h.form
            .class("gate-card form")
            .on("submit", AppMessage.SubmittedToken(), { preventDefault: true })
            .children(
              h.h1.children("Set up your Farstep"),
              h.p
                .class("muted")
                .children(
                  "This Farstep is new and has no owner yet. Paste the claim code that the install showed at its end. You become the owner.",
                ),
              h.input
                .attr("type", "password")
                .attr("autocomplete", "off")
                .attr("placeholder", "Claim code")
                .attr("aria-label", "Claim code")
                .value(model.token)
                .on("input", ({ value }) => AppMessage.ChangedToken({ value })),
              (model.tokenError ?? model.notice) === null
                ? null
                : h.p
                    .class("bad")
                    .attr("role", "alert")
                    .children(model.tokenError ?? model.notice),
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(h.isRunning(UseToken))
                .children("Continue"),
              h.p
                .class("muted small")
                .children(
                  "No code? It is in the file .env of your copy, as FARSTEP_CLAIM_CODE. The copy is in ~/.farstep/copies.",
                ),
            ),
        );
      }

      if (model.session === "needs-token") {
        const offered = model.signIn;

        const addresses = offered?.addresses ?? [];

        // Never leave a person with no way in: say why, and open the token form.
        const nothing =
          offered !== null &&
          !offered.passkey &&
          !offered.magicLink &&
          offered.providers.length === 0;

        const tokenForm = model.tokenForm || nothing;

        const busy =
          h.isRunning(PasskeySignIn) || h.isRunning(MagicLink) || h.isRunning(ProviderSignIn);

        return h.div.class("gate").children(
          h.div.class("gate-card form signin-card").children(
            h.span.class("signin-mark").attr("aria-hidden", "true").children(mark(h, 44)),
            h.h1.children("Sign in to Farstep"),
            model.notice === null
              ? null
              : h.p.class("signin-notice").attr("role", "status").children(model.notice),
            nothing
              ? h.p
                  .class("signin-notice")
                  .children(
                    addresses.length === 0
                      ? "This web address is new to Farstep, so passkeys do not work here yet. Sign in once with a device token."
                      : "This web address is new to Farstep, so passkeys do not work here yet. Use the address below, or sign in here once with a device token.",
                  )
              : null,
            offered === null || offered.passkey
              ? h.button
                  .class("button button-primary signin-wide")
                  .attr("type", "button")
                  .disabled(busy)
                  .on("click", AppMessage.ClickedPasskey())
                  .children(icon(h, "key", 16), "Sign in with a passkey")
              : null,
            offered === null
              ? null
              : offered.providers.map((provider) =>
                  h.button
                    .key(provider)
                    .class("button signin-wide")
                    .attr("type", "button")
                    .disabled(busy)
                    .on("click", AppMessage.ClickedProvider({ provider }))
                    .children(`Continue with ${providerLabel[provider]}`),
                ),
            offered !== null && offered.magicLink
              ? h.form
                  .class("signin-email")
                  .on("submit", AppMessage.SubmittedEmail(), { preventDefault: true })
                  .children(
                    h.div.class("signin-or").children(h.span.children("or")),
                    h.input
                      .attr("type", "email")
                      .attr("autocomplete", "email")
                      .attr("placeholder", "you@example.com")
                      .attr("aria-label", "Email address")
                      .value(model.email)
                      .on("input", ({ value }) => AppMessage.ChangedEmail({ value })),
                    h.button
                      .class("button signin-wide")
                      .attr("type", "submit")
                      .disabled(busy || model.email.trim() === "")
                      .children("Email me a sign-in link"),
                  )
              : null,
            addresses.map((address) =>
              h.a
                .key(address)
                .class("button signin-wide signin-address")
                .attr("href", offered?.carry === true ? carryUrl(address) : address)
                .children(
                  h.span.children(
                    offered?.carry === true ? "Use my sign-in from" : "Open Farstep at",
                  ),
                  h.span.class("signin-host").children(new URL(address).host),
                ),
            ),
            nothing
              ? null
              : h.button
                  .class("link-button signin-token-toggle")
                  .attr("type", "button")
                  .attr("aria-expanded", tokenForm ? "true" : "false")
                  .on("click", AppMessage.ToggledTokenForm())
                  .children("Use a device token instead"),
            tokenForm
              ? h.form
                  .class("form")
                  .on("submit", AppMessage.SubmittedToken(), { preventDefault: true })
                  .children(
                    h.p
                      .class("muted")
                      .children("Make one in Settings > Account, on a device that is signed in."),
                    h.input
                      .attr("type", "password")
                      .attr("autocomplete", "off")
                      .attr("placeholder", "Device token")
                      .attr("aria-label", "Device token")
                      .value(model.token)
                      .on("input", ({ value }) => AppMessage.ChangedToken({ value })),
                    model.tokenError === null
                      ? null
                      : h.p.class("bad").attr("role", "alert").children(model.tokenError),
                    h.button
                      .class("button")
                      .attr("type", "submit")
                      .disabled(h.isRunning(UseToken))
                      .children("Sign in"),
                  )
              : null,
          ),
        );
      }

      if (AppRoute.guards.SignInOn(model.route)) return SignInOnPage(h, { key: "sign-in-on" });

      const focus = focusOf(model.shown);
      const settings = projectSettingsOf(model.route);
      const accountSettings = accountSettingsOf(model.route);

      const place = pluginsOf(model.shown);

      const plugins = () =>
        place === null
          ? null
          : PluginsPage(h, { fallback: untilLoaded(h), key: "plugins", props: place });

      const page = AppRoute.match(model.shown, {
        Home: () => NewChatPage(h, { key: "home" }),
        Inbox: () =>
          InboxPage(h, {
            key: "inbox",
            props: { threadId: model.beside?.threadId ?? null },
            onEmit: {
              Beside: ({ changes, projectId, threadId }) =>
                AppMessage.OpenedBeside({ projectId, threadId, changes, anew: true }),
            },
          }),
        Projects: () => ProjectsPage(h, { key: "projects" }),
        Chat: ({ params }) =>
          ChatPage(h, { key: `chat-${params.projectId}`, props: { projectId: params.projectId } }),
        // Windows, which stand over the page below.
        NewProject: () => null,
        ProjectSettings: () => null,
        ProjectPeople: () => null,
        ProjectMemory: () => null,
        ProjectControls: () => null,
        Environment: () => null,
        Mcp: () => null,
        Skills: () => null,
        ProjectPlugins: () => null,
        ProjectPluginsTab: () => null,
        Plugins: plugins,
        PluginsTab: plugins,
        ReviewAgents: () => null,
        Deploys: () => null,
        Automations: () => null,
        Schedules: () => null,
        SignInOn: () => null,
        Welcome: () => WelcomePage(h, { fallback: untilLoaded(h), key: "welcome" }),
        Settings: () => null,
        General: () => null,
        Tools: () => null,
        Team: () => null,
        Device: () => null,
        Account: () => null,
        People: () => null,
        Organization: () => null,
        Memory: () => null,
        Controls: () => null,
        Preferences: () => null,
        Models: () => null,
        Usage: () => null,
        Shortcuts: () => null,
        Runs: () =>
          RunsPage(h, {
            fallback: untilLoaded(h),
            key: "runs",
            props: { projectId: null, threadId: null },
          }),
        ThreadRuns: ({ params }) =>
          RunsPage(h, {
            fallback: untilLoaded(h),
            key: `runs-${params.threadId}`,
            props: { projectId: params.projectId, threadId: params.threadId },
          }),
        Checks: ({ params }) =>
          ChecksPage(h, {
            fallback: untilLoaded(h),
            key: `checks-${params.projectId}-${params.repository}`,
            props: { projectId: params.projectId, repository: params.repository },
          }),
        Integrations: () => null,
        GeneralSkills: plugins,
        Project: ({ params }) =>
          ProjectPage(h, {
            key: `p-${params.projectId}`,
            props: { projectId: params.projectId, split: model.beside?.threadId ?? null },
            onEmit: {
              Beside: ({ projectId, threadId }) => AppMessage.OpenedBeside({ projectId, threadId }),
              Panel: () => AppMessage.ClosedBeside(),
              Deleted: ({ threadId }) => AppMessage.DeletedThread({ threadId }),
            },
          }),
        Thread: ({ params }) =>
          ThreadPage(h, {
            fallback: untilLoaded(h),
            key: `t-${params.threadId}`,
            props: { projectId: params.projectId, threadId: ThreadId.make(params.threadId) },
          }),
        Artifact: ({ params }) =>
          ArtifactPage(h, {
            fallback: untilLoaded(h),
            key: `a-${params.projectId}-${params.artifactId}`,
            props: { projectId: params.projectId, artifactId: params.artifactId },
          }),
        Shared: () => null,
        NotFound: () =>
          h.section
            .class("page narrow")
            .children(
              h.h1.class("page-title").children("Page not found"),
              h.a.attr("href", AppRoute.Home.href()).children("Go home"),
            ),
      });

      const waits = AsyncResult.getOrElse(h.queries.projects, () => []).some(
        (project) => project.state === "WaitingOnYou",
      );

      return h.div
        .class(
          "shell",
          model.drawer && "drawer-open",
          model.collapsed && "collapsed",
          (focus.section === "thread" || focus.section === "project" || focus.section === "chat") &&
            "route-thread",
        )
        .children(
          h.header.class("topbar").children(
            h.button
              .class("icon-button")
              .attr("aria-label", waits ? "Open menu. Something needs you" : "Open menu")
              .attr("aria-expanded", model.drawer ? "true" : "false")
              .on("click", AppMessage.ToggledDrawer())
              .children(icon(h, "menu", 18), waits ? h.span.class("dot-signal") : null),
            h.a.class("topbar-brand").attr("href", AppRoute.Home.href()).children("Farstep"),
            h.a
              .class("icon-button topbar-new")
              .attr("href", AppRoute.Home.href())
              .attr("aria-label", "New chat")
              .children(icon(h, "plus", 18)),
          ),
          h.aside.class("sidebar").children(
            Sidebar(h, {
              key: "sidebar",
              props: focus,
              onEmit: {
                Navigated: () => AppMessage.ClosedDrawer(),
                Collapsed: () => AppMessage.ToggledCollapsed(),
                Searched: () => AppMessage.OpenedSearch(),
              },
            }),
          ),
          h.div.class("scrim").attr("aria-hidden", "true").on("click", AppMessage.ClosedDrawer()),
          h.main.class("sheet", model.beside !== null && "sheet-split").children(
            model.collapsed
              ? h.button
                  .class("icon-button expand-sidebar")
                  .attr("aria-label", "Show sidebar")
                  .on("click", AppMessage.ToggledCollapsed())
                  .children(icon(h, "panel"))
              : null,
            model.collapsed ? null : resizer(h, "sidebar", "Resize the sidebar"),
            page,
            model.beside === null
              ? null
              : h.div
                  .key("beside")
                  .class("beside")
                  .children(
                    resizer(h, "beside", "Resize the thread"),
                    h.button
                      .class("icon-button beside-close")
                      .attr("type", "button")
                      .attr("aria-label", "Back to the list")
                      .attr("title", "Back to the list")
                      .on("click", AppMessage.ClosedBeside())
                      .children(icon(h, "back", 17, 2)),
                    ThreadPage(h, {
                      fallback: untilLoaded(h),
                      key: `beside-${model.beside.threadId}-${model.beside.openedAt ?? ""}`,
                      props: {
                        projectId: model.beside.projectId,
                        threadId: ThreadId.make(model.beside.threadId),
                        beside: true,
                        changes: model.beside.changes,
                        repository: model.beside.repository,
                        change: model.beside.change,
                        run: model.beside.run,
                      },
                      // The tabs of a thread stay on its side.
                      onEmit: {
                        Beside: (thread) => AppMessage.OpenedBeside(thread),
                        Panel: () => AppMessage.ClosedBeside(),
                        Deleted: ({ threadId }) => AppMessage.DeletedThread({ threadId }),
                      },
                    }),
                  ),
          ),
          isNewProject(model.route)
            ? NewProjectDialog(h, {
                fallback: untilOpened(h),
                key: "new-project",
                onEmit: { Closed: () => AppMessage.ClosedWindow() },
              })
            : null,
          settings === null
            ? null
            : ProjectSettingsWindow(h, {
                fallback: untilOpened(h),
                key: `settings-${settings.projectId}`,
                props: {
                  ...settings,
                  pluginsTab: pluginsOf(model.route)?.tab ?? "connections",
                },
                onEmit: { Closed: () => AppMessage.ClosedWindow() },
              }),
          accountSettings === null
            ? null
            : AccountSettingsWindow(h, {
                fallback: untilOpened(h),
                key: "account-settings",
                props: accountSettings,
                onEmit: { Closed: () => AppMessage.ClosedWindow() },
              }),
          model.search
            ? SearchPalette(h, {
                key: "search",
                props: { projectId: focus.projectId },
                onEmit: { Closed: () => AppMessage.ClosedSearch() },
              })
            : null,
        );
    },
  })
  .pipe(
    Component.provide([
      StartSession.layer,
      LoadSignIn.layer,
      PasskeySignIn.layer,
      MagicLink.layer,
      ProviderSignIn.layer,
      UseToken.layer,
      NotificationFeed.layer,
      NoteTimeZone.layer,
      ListProjects.layer,
    ]),
  );
