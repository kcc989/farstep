import { GetInbox, ListProjects, NoteTimeZone } from "./client/Rpc.ts";
import { ThreadId } from "@farstep/contract/Ids";
import type { Project } from "@farstep/contract/Project";
import { type Inbox, inboxCount } from "@farstep/contract/Inbox";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html, type HtmlKeyboard, HtmlSubscription } from "effect/ui/html";
import { NotificationFeed } from "./client/Feeds.ts";
import { RESTORING, SaveApiUrl, SessionState, UseToken, apiUrl } from "./client/Session.ts";
import {
  LoadSignIn,
  MagicLink,
  AccessSignIn,
  PasskeySignIn,
  ProviderSignIn,
  SignInLink,
  StartSession,
  UseLink,
  carryUrl,
} from "./client/SignIn.ts";
import { AuthConfig, OAuthProvider } from "@farstep/contract/User";
import { ChatPage, NewChatPage, ProjectPage, ProjectsPage } from "./components/Pages.ts";
import { InboxPage } from "./components/Inbox.ts";
import { SearchPalette } from "./components/Search.ts";
import { showWaiting } from "./client/Waiting.ts";
import { Press, Pressed } from "./client/Shortcuts.ts";
import { Trail, Travel, Way, readTrail, trails } from "./client/Trail.ts";
import {
  ThreadPage,
  ArtifactPage,
  ChecksPage,
  PluginsPage,
  RestoringPage,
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
import { ConnectAgentPage } from "./components/ConnectAgent.ts";
import { SignInOnPage } from "./components/SignInOn.ts";
import {
  accountSettingsOf,
  AppRoute,
  focusOf,
  pluginsOf,
  projectSettingsOf,
  type Section,
} from "./routes.ts";
import { arrows } from "./ui/Arrows.ts";
import { resizer } from "./ui/Resizer.ts";
import { icon, mark, scene } from "./ui/Icons.ts";

const Session = Schema.Union([Schema.Literal("checking"), SessionState]);

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  NotedTimeZone: {},
  CheckedSession: {
    session: SessionState,
    notice: Schema.NullOr(Schema.String),
    link: Schema.NullOr(SignInLink),
  },
  KeptSession: {},
  ClickedLink: {},
  UsedLink: { error: Schema.NullOr(Schema.String) },
  LoadedSignIn: { config: AuthConfig },
  ClickedPasskey: {},
  ClickedAccess: {},
  ChangedEmail: { value: Schema.String },
  SubmittedEmail: {},
  ClickedProvider: { provider: OAuthProvider },
  SignInFinished: { error: Schema.NullOr(Schema.String), sent: Schema.Boolean },
  ToggledTokenForm: {},
  LeftForProvider: {},
  ToggledDrawer: {},
  ClosedDrawer: {},
  ToggledCollapsed: {},
  ChangedTrail: { trail: Schema.NullOr(Trail) },
  ClickedArrow: { way: Way },
  OpenedSearch: {},
  ClosedWindow: {},
  Navigated: {},
  ClosedSearch: {},
  ToggledKeys: {},
  ChangedRoom: { room: Schema.Boolean },
  /** The side panel of the project takes its place back from the thread. */
  ClosedThread: {},
  DeletedThread: { threadId: Schema.String },
  PressedKey: { what: Pressed },
  ChangedToken: { value: Schema.String },
  SubmittedToken: {},
  CheckedToken: { ok: Schema.Boolean },
  ClickedRetry: {},
  /** A restore replaces the data of the deployment now. */
  Restoring: {},
  ChangedServer: { value: Schema.String },
  SubmittedServer: {},
});

const checkSession = StartSession.make().pipe(
  Command.map((checked) => AppMessage.CheckedSession(checked)),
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
 * A thread always shows in the side panel of its project's chat, wherever it was opened. On a touch
 * screen, and in a narrower window, there is room for one: the thread is the page.
 */
const ROOM_FOR_TWO = "(min-width: 1100px) and (hover: hover)";

/** A key that presses a control of the page, also while the person types. */
const pressed = (
  what: typeof Pressed.Type,
  key: Omit<HtmlKeyboard.Shortcut<never>, "message" | "whileTyping">,
) => ({ ...key, whileTyping: true, message: AppMessage.PressedKey({ what }) });

/** A page that nobody looks at asks for the inbox this often. A query rests while its page is hidden. */
const HIDDEN_EVERY = "1 minute";

const readInbox = Stream.fromEffectDrain(GetInbox.invalidate());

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

const pageNames: Partial<Record<Section, string>> = {
  home: "New chat",
  inbox: "Inbox",
  projects: "Projects",
  newProject: "New project",
  plugins: "Plugins",
  runs: "Run history",
};

/**
 * The name of a page or a window in the title of the tab; null while it is not known. A thread, an
 * artifact and a shared thread say their own.
 */
const nameOf = (route: AppRoute, projects: ReadonlyArray<Project>): string | null => {
  const { guards } = AppRoute;

  if (guards.Checks(route)) return `Checks: ${route.params.repository}`;

  if (guards.Welcome(route)) return "Welcome";

  if (guards.SignInOn(route)) return "Sign in";

  if (guards.ConnectAgent(route)) return "Connect an agent";

  if (guards.NotFound(route)) return "Page not found";

  if (accountSettingsOf(route) !== null) return "Settings";

  const { projectId, section } = focusOf(route);
  const project = projects.find((one) => one.id === projectId)?.name ?? null;

  if (projectSettingsOf(route) !== null)
    return project === null ? "Project settings" : `Project settings · ${project}`;

  return section === "project" || section === "chat" ? project : (pageNames[section] ?? null);
};

/** With the name of the app after it, but not twice for a project that is called Farstep too. */
const inTab = (name: string | null) =>
  name === null ? "Farstep" : /(^|· )Farstep$/.test(name) ? name : `${name} · Farstep`;

const showCount = (count: number, at: number) =>
  Subscription.make("waiting", [count, at], ([shown]) =>
    Stream.fromEffectDrain(Effect.sync(() => showWaiting(shown))),
  );

/**
 * Shows the inbox's number outside the page. While it is not known, such as on a reload, what is
 * there stays. The time of the answer is a part of it, because another page can have changed the
 * number on the app's icon since.
 */
const waiting = (session: typeof Session.Type, inbox: AsyncResult.AsyncResult<Inbox, unknown>) => {
  if (session === "needs-token" || session === "unclaimed") return showCount(0, 0);

  return (
    session === "ready" &&
    AsyncResult.isSuccess(inbox) &&
    showCount(inboxCount(inbox.value), inbox.timestamp)
  );
};

/** The web client: session gate, then the sidebar and the routed page. */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    /** The page shown: the route, or the page under a window. */
    shown: AppRoute,
    session: Session,
    restoring: Schema.Boolean,
    drawer: Schema.Boolean,
    collapsed: Schema.Boolean,
    /** Null when the browser cannot tell where back and forward lead. */
    trail: Schema.NullOr(Trail),
    search: Schema.Boolean,
    /** A thread fits beside the chat of its project (`ROOM_FOR_TWO`). */
    room: Schema.Boolean,
    token: Schema.String,
    tokenError: Schema.NullOr(Schema.String),
    server: Schema.String,
    /** What the sign-in page offers, once loaded. */
    signIn: Schema.NullOr(AuthConfig),
    email: Schema.String,
    /** A sign-in problem or "check your email", shown on the sign-in page. */
    notice: Schema.NullOr(Schema.String),
    /** A sign-in link opened on a device that is signed in: the person decides. */
    link: Schema.NullOr(SignInLink),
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
    // The number of the sidebar, for the icon of the tab and of the installed app.
    inbox: {
      query: GetInbox,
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
        restoring: false,
        drawer: false,
        collapsed: false,
        trail: readTrail(),
        search: false,
        room: globalThis.matchMedia(ROOM_FOR_TWO).matches,
        token: "",
        tokenError: null,
        server: apiUrl(),
        signIn: null,
        email: "",
        notice: null,
        link: null,
        tokenForm: false,
      });

      return isShared($.props.route) ? next : next.run(checkSession);
    },
    update: {
      ChangedRoute: ($, { route }) => {
        if (isWindow(route)) return $.evolve({ route, drawer: false, search: false });

        // An artifact of the chat, in full screen, would hide the thread that opens beside it.
        const next = $.evolve({ route, shown: route, drawer: false, search: false }).run(showChats);

        // Leaving a shared link for the app: check the session it skipped.
        return isShared($.model.route) && !isShared(route) && $.model.session === "checking"
          ? next.run(checkSession)
          : next;
      },
      OpenedSearch: ($) => $.evolve({ search: true, drawer: false }),
      ChangedRoom: ($, { room }) => $.evolve({ room }),
      ClosedThread: ($) => {
        const { shown } = $.model;

        return AppRoute.guards.Thread(shown)
          ? $.run(
              Navigation.Project.push({ params: { projectId: shown.params.projectId } }).pipe(
                Command.map(() => AppMessage.Navigated()),
              ),
            )
          : $.model;
      },
      DeletedThread: ($, { threadId }) => {
        const { shown } = $.model;

        return AppRoute.guards.Thread(shown) && shown.params.threadId === threadId
          ? $.run(
              Navigation.Project.replace({ params: { projectId: shown.params.projectId } }).pipe(
                Command.map(() => AppMessage.Navigated()),
              ),
            )
          : $.model;
      },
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
      ChangedTrail: ($, { trail }) => $.evolve({ trail }),
      ClickedArrow: ($, { way }) => $.run(Travel.make({ way }).pipe(Command.asNoop)),
      ToggledCollapsed: ($) => $.evolve({ collapsed: (value) => !value }),
      CheckedSession: ($, { session, notice, link }) => {
        // Nothing of the account loads before the person has decided about the link.
        if (link !== null) return $.evolve({ link, notice });

        const next = $.evolve({ session, notice });

        if (session === "needs-token") return next.run(loadSignIn);

        // Agents use the zone of the device a person used last, unless they set one.
        return session === "ready" ? next.run(noteTimeZone()) : next;
      },
      KeptSession: ($) =>
        $.evolve({ session: "ready", link: null, notice: null }).run(noteTimeZone()),
      ClickedLink: ($) =>
        $.model.link === null
          ? $.model
          : $.evolve({ notice: null }).run(
              UseLink.make({ link: $.model.link }).pipe(
                Command.map((error) => AppMessage.UsedLink({ error })),
              ),
            ),
      // Without an error the page opens again as the other person.
      UsedLink: ($, { error }) => $.evolve({ notice: error }),
      NotedTimeZone: ($) => $.model,
      LoadedSignIn: ($, { config }) => $.evolve({ signIn: config }),
      ClickedPasskey: ($) =>
        $.evolve({ notice: null }).run(
          PasskeySignIn.make().pipe(
            Command.map((error) => AppMessage.SignInFinished({ error, sent: false })),
          ),
        ),
      ClickedAccess: ($) =>
        $.evolve({ notice: null }).run(
          AccessSignIn.make().pipe(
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

        // A magic link waits for the email; the others signed this device in.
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
      Restoring: ($) => ($.model.restoring ? $ : $.evolve({ restoring: true })),
      ClickedRetry: ($) => $.evolve({ session: "checking" }).run(checkSession),
    },
    head: ({ model, queries }) => {
      const { link, restoring, route, session, shown } = model;

      if (!isShared(route)) {
        if (link !== null || session === "needs-token") return [Head.title(inTab("Sign in"))];

        if (session === "unclaimed") return [Head.title(inTab("Set up"))];

        // Until the session is known, the page can still turn out to be the sign-in.
        if (restoring || session !== "ready") return [Head.title(inTab(null))];
      }

      const projects = AsyncResult.getOrElse(queries.projects, () => []);

      return [
        Head.title(inTab(nameOf(shown, projects))),
        Head.titleTemplate(inTab),
        // A window has an address of its own, so its name goes before that of the page under it.
        ...(isWindow(route)
          ? [Head.reduce(() => ({ title: inTab(nameOf(route, projects)) }))]
          : []),
      ];
    },
    subscriptions: ({ model, queries }) => [
      waiting(model.session, queries.inbox),
      model.session === "ready" &&
        Subscription.make(
          "hidden-inbox",
          Stream.tick(HIDDEN_EVERY).pipe(
            Stream.filter(() => document.hidden),
            Stream.flatMap(() => readInbox),
          ),
        ),
      // A notification says that something waits now.
      model.session === "ready" &&
        Subscription.make(
          "notified",
          AsyncResult.getOrElse(queries.notifications, () => 0),
          (count) => (count === 0 ? Stream.empty : readInbox),
        ),
      Subscription.make(
        "restoring",
        Stream.fromEventListener(globalThis, RESTORING).pipe(Stream.as(AppMessage.Restoring())),
      ),
      Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
      Subscription.make(
        "trail",
        trails.pipe(Stream.map((trail) => AppMessage.ChangedTrail({ trail }))),
      ),
      HtmlSubscription.onMediaQuery(ROOM_FOR_TWO, (room) => AppMessage.ChangedRoom({ room })),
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

      if (model.link !== null)
        return h.div
          .class("gate")
          .children(
            h.div
              .class("gate-card")
              .children(
                h.h1.children("Use this sign-in link?"),
                h.p
                  .class("muted")
                  .children(
                    "You are already signed in. This link signs this browser in to the account that the link is for. Use it only if you asked for it, or if you know who sent it.",
                  ),
                model.notice === null
                  ? null
                  : h.p.class("bad").attr("role", "alert").children(model.notice),
                h.div
                  .class("form-actions")
                  .children(
                    h.button
                      .class("button button-primary")
                      .attr("type", "button")
                      .on("click", AppMessage.KeptSession())
                      .children("Stay signed in"),
                    h.button
                      .class("button")
                      .attr("type", "button")
                      .disabled(h.isRunning(UseLink))
                      .on("click", AppMessage.ClickedLink())
                      .children("Use the link"),
                  ),
              ),
          );

      if (model.restoring && model.session === "ready")
        return RestoringPage(h, { key: "restoring", fallback: untilLoaded(h) });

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

        // The other address sent the browser here for a sign-in, and there is none here either. A
        // link back would send it round in a circle.
        const carrying = AppRoute.guards.SignInOn(model.route);
        const addresses = carrying ? [] : (offered?.addresses ?? []);

        // Never leave a person with no way in: say why, and open the token form.
        const nothing =
          offered !== null &&
          !offered.passkey &&
          offered.access !== true &&
          !offered.magicLink &&
          offered.providers.length === 0;

        const tokenForm = model.tokenForm || nothing;

        const busy =
          h.isRunning(PasskeySignIn) ||
          h.isRunning(AccessSignIn) ||
          h.isRunning(MagicLink) ||
          h.isRunning(ProviderSignIn);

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
            carrying &&
              !nothing &&
              model.notice === null &&
              offered !== null &&
              offered.access !== true
              ? h.p
                  .class("signin-notice")
                  .attr("role", "status")
                  .children(
                    "This browser is not signed in at this address either. Sign in here, or make a device token on a device that is signed in.",
                  )
              : null,
            offered?.access === true
              ? h.button
                  .class("button button-primary signin-wide")
                  .attr("type", "button")
                  .disabled(busy)
                  .on("click", AppMessage.ClickedAccess())
                  .children("Continue with Cloudflare")
              : null,
            offered === null || offered.passkey
              ? h.button
                  .class("button signin-wide", offered?.access !== true && "button-primary")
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

      if (AppRoute.guards.ConnectAgent(model.route))
        return ConnectAgentPage(h, { key: "connect-agent" });

      const focus = focusOf(model.shown);
      const settings = projectSettingsOf(model.route);
      const accountSettings = accountSettingsOf(model.route);

      const place = pluginsOf(model.shown);

      const plugins = () =>
        place === null
          ? null
          : PluginsPage(h, { fallback: untilLoaded(h), key: "plugins", props: place });

      // The address of a project's own chat, or of a conversation, can be that of a thread too.
      const isChat = (threadId: string) =>
        AsyncResult.getOrElse(h.queries.projects, () => []).some(
          (project) => project.orchestratorId === threadId,
        );

      const beside =
        model.room &&
        AppRoute.guards.Thread(model.shown) &&
        !AsyncResult.isInitial(h.queries.projects) &&
        !isChat(model.shown.params.threadId)
          ? model.shown.params
          : null;

      const projectPage = (projectId: string) =>
        ProjectPage(h, {
          key: `p-${projectId}`,
          props: { projectId, split: beside?.threadId ?? null, chat: false },
          onEmit: {
            Panel: () => AppMessage.ClosedThread(),
            Deleted: ({ threadId }) => AppMessage.DeletedThread({ threadId }),
          },
        });

      const page = AppRoute.match(model.shown, {
        Home: () => NewChatPage(h, { key: "home" }),
        Inbox: () => InboxPage(h, { key: "inbox" }),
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
        ConnectAgent: () => null,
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
        Project: ({ params }) => projectPage(params.projectId),
        Thread: ({ params }) =>
          beside !== null
            ? projectPage(params.projectId)
            : model.room && AsyncResult.isInitial(h.queries.projects)
              ? h.div.class("page-loading").children("Loading thread")
              : ThreadPage(h, {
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
            .class("inbox-none not-found")
            .children(
              scene(h),
              h.h1.children("Page not found"),
              h.p.children(
                "There is nothing at this address. The link can be old or mistyped. Pick a project in the sidebar, or start again from Home.",
              ),
              h.a.class("button").attr("href", AppRoute.Home.href()).children("Go to Home"),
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
              props: { ...focus, trail: model.trail },
              onEmit: {
                Navigated: () => AppMessage.ClosedDrawer(),
                Collapsed: () => AppMessage.ToggledCollapsed(),
                Traveled: ({ way }) => AppMessage.ClickedArrow({ way }),
                Searched: () => AppMessage.OpenedSearch(),
              },
            }),
          ),
          h.div.class("scrim").attr("aria-hidden", "true").on("click", AppMessage.ClosedDrawer()),
          h.main.class("sheet", beside !== null && "sheet-split").children(
            model.collapsed
              ? h.div.class("expand-sidebar").children(
                  h.button
                    .class("icon-button")
                    .attr("type", "button")
                    .attr("aria-label", "Show sidebar")
                    .on("click", AppMessage.ToggledCollapsed())
                    .children(icon(h, "panel")),
                  arrows(h, model.trail, (way) => AppMessage.ClickedArrow({ way })),
                )
              : null,
            model.collapsed ? null : resizer(h, "sidebar", "Resize the sidebar"),
            page,
            beside === null
              ? null
              : h.div
                  .key("beside")
                  .class("beside")
                  .children(
                    resizer(h, "beside", "Resize the thread"),
                    h.a
                      .class("icon-button beside-close")
                      .attr(
                        "href",
                        AppRoute.Project.href({ params: { projectId: beside.projectId } }),
                      )
                      .attr("aria-label", "All threads")
                      .attr("title", "All threads")
                      .children(icon(h, "back", 17, 2)),
                    ThreadPage(h, {
                      fallback: untilLoaded(h),
                      key: `t-${beside.threadId}`,
                      props: {
                        projectId: beside.projectId,
                        threadId: ThreadId.make(beside.threadId),
                        beside: true,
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
      UseLink.layer,
      LoadSignIn.layer,
      AccessSignIn.layer,
      PasskeySignIn.layer,
      MagicLink.layer,
      ProviderSignIn.layer,
      UseToken.layer,
      NotificationFeed.layer,
      NoteTimeZone.layer,
      ListProjects.layer,
      GetInbox.layer,
    ]),
  );
