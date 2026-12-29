import type { Credential } from "@farstep/contract/Credential";
import { Provider } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import type { ApiClient } from "../client/ApiClient.ts";
import { AnswerAuth, AuthFeed } from "../client/Feeds.ts";
import { FinishOpenRouter, StartOpenRouter } from "../client/OpenRouter.ts";
import { CredentialsTag, DeleteCredential, ListCredentials, WarmSignIn } from "../client/Rpc.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { settingsRow, settingsSection } from "../ui/Settings.ts";
import { providerLogo, providerName } from "../ui/View.ts";
import { FocusField } from "./Focus.ts";

/** What each credential is, in the words of the plan the owner pays for. */
const providerAbout: Record<Provider, string> = {
  "claude-subscription": "Pro, Max or Ultra plan. Runs Claude Code.",
  "codex-subscription": "Plus or Pro plan. Runs Codex.",
  "antigravity-subscription": "Your Google account. Runs the agy CLI.",
  "openrouter-key": "Any model, billed to your OpenRouter account.",
  "anthropic-key": "Claude models, billed to your API credits. No workspace needed for chat.",
};

/** Where the owner approves, as the sign-in button says it. */
const providerSite: Record<Provider, string> = {
  "claude-subscription": "Claude",
  "codex-subscription": "ChatGPT",
  "antigravity-subscription": "Google",
  "openrouter-key": "OpenRouter",
  "anthropic-key": "the Claude Console",
};

/** The accounts as people know them. A Claude plan and a Claude key are one account here. */
const accounts: ReadonlyArray<{
  readonly name: string;
  readonly about: string;
  readonly providers: readonly [Provider, ...ReadonlyArray<Provider>];
}> = [
  {
    name: "Claude",
    about: "Your Claude plan, an API key, or both",
    providers: ["claude-subscription", "anthropic-key"],
  },
  { name: "ChatGPT", about: "Your Plus or Pro plan", providers: ["codex-subscription"] },
  {
    name: "Google Antigravity",
    about: "Your Google account",
    providers: ["antigravity-subscription"],
  },
  { name: "OpenRouter", about: "Any model, with one key", providers: ["openrouter-key"] },
];

/** What a connected account runs on, in a few words. */
const connectedAs: Record<Provider, string> = {
  "claude-subscription": "Subscription",
  "codex-subscription": "Subscription",
  "antigravity-subscription": "Your Google account",
  "openrouter-key": "API key",
  "anthropic-key": "API key",
};

const DAY = 86_400_000;

const daysLeft = (expiresAt: number, now: number) =>
  Math.max(0, Math.round((expiresAt - now) / DAY));

/** A pasted code arrives in one input event; typing adds a character at a time. */
const PASTE_JUMP = 8;

/** Copy text to the clipboard. */
const CopyText = Command.make("farstep/CopyText", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

/**
 * A sign-in code as the provider's page gives it to copy: Claude's `code#state`, or Google's
 * `4/…`. Only text of this shape is taken from the clipboard.
 */
const SIGN_IN_CODE = /^(?:[\w-]{16,}#[\w-]{16,}|4\/[\w-]{20,})$/;

/** The sign-in code on the clipboard, or "": the browser may ask the owner, or refuse. */
const ReadCopiedCode = Command.make("farstep/ReadCopiedCode", {}, () =>
  Effect.tryPromise(() => globalThis.navigator.clipboard.readText()).pipe(
    Effect.map((text) => text.trim()),
    Effect.map((text) => (SIGN_IN_CODE.test(text) ? text : "")),
    Effect.orElseSucceed(() => ""),
  ),
);

/** How long a sent code may go unanswered before the sign-in gives up. The CLI answers in seconds. */
const QUIET_LIMIT = "20 seconds";

const WaitQuiet = Command.make("farstep/WaitQuiet", {}, () => Effect.sleep(QUIET_LIMIT));

/** Refetch the credential list, after a sign-in saved one. */
class RefreshCredentials extends Command.Service<RefreshCredentials>()(
  "farstep/RefreshCredentials",
  { args: {}, success: Schema.Void, invalidates: () => [CredentialsTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/* ---------- One sign-in, inside its card ---------- */

const AuthFlowMessage = UiSchema.TaggedEnum({
  ChangedAnswer: { value: Schema.String },
  SubmittedAnswer: {},
  SentAnswer: { ok: Schema.Boolean },
  CheckStalled: {},
  ClickedOpen: { code: Schema.String },
  CameBack: {},
  FoundCode: { value: Schema.String },
  ClickedToken: {},
  ClickedClose: {},
  ClickedRetry: {},
  SignedIn: {},
});

const AuthFlowEvents = UiSchema.TaggedEnum({ Closed: {}, Finished: {}, Retry: {} });

type FlowH = Html.H<typeof AuthFlowMessage.Type>;

const waiting = (h: FlowH, text: string) =>
  h.p
    .class("cred-wait")
    .attr("aria-live", "polite")
    .children(spinner(h, 14), h.span.children(text));

const cancel = (h: FlowH, label = "Cancel") =>
  h.button
    .class("button button-quiet button-small")
    .on("click", AuthFlowMessage.ClickedClose())
    .children(label);

const failure = (h: FlowH, reason: string) =>
  h.div
    .class("cred-flow")
    .children(
      h.p.class("cred-text bad").attr("role", "alert").children(reason),
      h.div
        .class("button-row")
        .children(
          h.button
            .class("button button-primary button-small")
            .on("click", AuthFlowMessage.ClickedRetry())
            .children("Try again"),
          cancel(h, "Close"),
        ),
    );

export const AuthFlow = Html.component({
  name: "AuthFlow",
  props: Schema.Struct({
    provider: Provider,
    label: Schema.String,
    renew: Schema.String,
    method: Schema.Literals(["browser", "token"]),
    /** A key of the organization, not the person's own. */
    team: Schema.Boolean,
    attempt: Schema.Number,
  }),
  model: Schema.Struct({
    answer: Schema.String,
    sent: Schema.Boolean,
    opened: Schema.Boolean,
    stalled: Schema.Boolean,
    /** Switched to pasting a `claude setup-token` token mid sign-in. */
    token: Schema.Boolean,
  }),
  message: AuthFlowMessage,
  events: AuthFlowEvents,
  queries: {
    auth: {
      query: AuthFeed,
      args: ({ props, model }) => ({
        provider: props.provider,
        label: props.label,
        renew: props.renew,
        method: model.token ? "token" : props.method,
        team: props.team,
        attempt: props.attempt,
      }),
      // A finished sign-in closes itself: no Done button to press.
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value.done !== null
          ? AuthFlowMessage.SignedIn()
          : undefined,
    },
  },
})
  .make({
    init: () => ({ answer: "", sent: false, opened: false, stalled: false, token: false }),
    update: {
      ChangedAnswer: ($, { value }) => {
        const pasted = value.trim().length - $.model.answer.trim().length >= PASTE_JUMP;
        const auth = AsyncResult.getOrElse($.queries.auth, () => null);
        const need = auth?.need ?? null;

        // A pasted code is sent at once; a typed one waits for Enter or Save.
        if (!pasted || need === null || $.model.sent) return $.evolve({ answer: value });

        return $.evolve({ answer: value, sent: true }).run(
          AnswerAuth.make({
            sessionId: need.sessionId,
            text: value.trim(),
            team: $.props.team,
          }).pipe(Command.map((result) => AuthFlowMessage.SentAnswer({ ok: result.ok }))),
        );
      },
      SubmittedAnswer: ($) => {
        const auth = AsyncResult.getOrElse($.queries.auth, () => null);
        const need = auth?.need ?? null;

        if (need === null || $.model.answer.trim() === "" || $.model.sent) return $.model;

        return $.evolve({ sent: true }).run(
          AnswerAuth.make({
            sessionId: need.sessionId,
            text: $.model.answer.trim(),
            team: $.props.team,
          }).pipe(Command.map((result) => AuthFlowMessage.SentAnswer({ ok: result.ok }))),
        );
      },
      // A deploy can cut the stream after the code is sent: give up rather than check forever.
      SentAnswer: ($, { ok }) =>
        ok
          ? $.evolve({ sent: true }).run(
              WaitQuiet.make({}).pipe(Command.map(() => AuthFlowMessage.CheckStalled())),
            )
          : $.evolve({ sent: false }),
      CheckStalled: ($) => {
        const auth = AsyncResult.getOrElse($.queries.auth, () => null);
        const open = auth !== null && auth.done === null && auth.failed === null;

        return open && $.model.sent ? $.evolve({ stalled: true }) : $.model;
      },
      ClickedOpen: ($, { code }) => {
        const opened = $.evolve({ opened: true });

        return code === ""
          ? opened
          : opened.run(CopyText.make({ text: code }).pipe(Command.asNoop));
      },
      // Back from the ChatGPT tab: ask the server to check now, not at its next poll.
      CameBack: ($) => {
        const auth = AsyncResult.getOrElse($.queries.auth, () => null);
        const session = auth?.codeSession ?? null;

        if (auth === null || auth.done !== null || auth.failed !== null) return $.model;

        // Back from Claude or Google with the code copied: take it, with no paste.
        if (auth.need !== null && auth.url !== null && !$.model.sent && $.model.answer === "")
          return $.run(
            ReadCopiedCode.make({}).pipe(
              Command.map((value) => AuthFlowMessage.FoundCode({ value })),
            ),
          );

        if (session === null) return $.model;

        return $.run(
          AnswerAuth.make({ sessionId: session, text: "poll", team: $.props.team }).pipe(
            Command.asNoop,
          ),
        );
      },
      FoundCode: ($, { value }) => {
        const auth = AsyncResult.getOrElse($.queries.auth, () => null);
        const need = auth?.need ?? null;

        if (value === "" || need === null || $.model.sent || $.model.answer !== "") return $.model;

        return $.evolve({ answer: value, sent: true }).run(
          AnswerAuth.make({ sessionId: need.sessionId, text: value, team: $.props.team }).pipe(
            Command.map((result) => AuthFlowMessage.SentAnswer({ ok: result.ok })),
          ),
        );
      },
      ClickedToken: ($) =>
        $.evolve({ token: true, answer: "", sent: false, opened: false, stalled: false }),
      ClickedClose: ($) => $.emit(AuthFlowEvents.Closed()),
      ClickedRetry: ($) => $.emit(AuthFlowEvents.Retry()),
      SignedIn: ($) =>
        $.run(RefreshCredentials.make({}).pipe(Command.asNoop)).emit(AuthFlowEvents.Finished()),
    },
    subscriptions: ({ model }) => [
      model.opened &&
        Subscription.make(
          "auth-came-back",
          Stream.fromEventListener(globalThis, "focus").pipe(Stream.as(AuthFlowMessage.CameBack())),
        ),
    ],
    view: (h, model) =>
      AsyncResult.match(h.queries.auth, {
        onInitial: () =>
          h.div
            .class("cred-flow")
            .children(waiting(h, "Getting the sign-in page ready…"), h.div.children(cancel(h))),
        onFailure: () => failure(h, "Sign-in could not start. Try again."),
        onSuccess: ({ value }) => {
          if (value.done !== null) return waiting(h, "Connected.");

          // Claude's other way in, offered while the browser sign-in is open or after it fails.
          const tokenLink =
            h.props.provider === "claude-subscription" &&
            h.props.method === "browser" &&
            !model.token
              ? h.button
                  .class("cred-alt cred-alt-inline")
                  .on("click", AuthFlowMessage.ClickedToken())
                  .children("Paste a token from claude setup-token instead")
              : null;

          if (value.failed !== null)
            return h.div.class("cred-flow").children(failure(h, value.failed), tokenLink);

          if (model.stalled)
            return h.div
              .class("cred-flow")
              .children(
                failure(
                  h,
                  "Claude did not answer after the code was sent. Try again with a new code.",
                ),
                tokenLink,
              );

          const site = providerSite[h.props.provider];
          const { url, code, need } = value;

          // Before the provider answers: the workspace is starting.
          if (url === null && need === null)
            return h.div
              .class("cred-flow")
              .children(
                waiting(h, value.progress ?? "Getting the sign-in page ready…"),
                h.div.children(cancel(h)),
                tokenLink,
              );

          // A key to paste (OpenRouter's fallback): no page to open.
          if (url === null && need !== null)
            return h.div.class("cred-flow").children(
              h.form
                .class("cred-key-row")
                .on("submit", AuthFlowMessage.SubmittedAnswer(), { preventDefault: true })
                .children(
                  h.input
                    .attr("type", need.secret ? "password" : "text")
                    .attr("autocomplete", "off")
                    .onMount(FocusField())
                    .attr("aria-label", need.prompt)
                    .attr("placeholder", need.prompt)
                    .value(model.answer)
                    .on("input", ({ value: text }) =>
                      AuthFlowMessage.ChangedAnswer({ value: text }),
                    ),
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(model.answer.trim() === "" || model.sent)
                    .children(model.sent ? "Checking" : "Save"),
                  cancel(h),
                ),
            );

          const open = h.a
            .class("button button-primary")
            .attr("href", url ?? "")
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .on("click", AuthFlowMessage.ClickedOpen({ code: code ?? "" }))
            .children(
              code === null ? `Open ${site} sign-in` : `Copy code and open ${site}`,
              icon(h, "arrowRight", 15, 2),
            );

          // Device code (ChatGPT): one click copies the code and opens the page.
          if (code !== null)
            return h.div
              .class("cred-flow")
              .children(
                h.div
                  .class("cred-code-row")
                  .children(
                    h.span.class("cred-code").attr("aria-label", "Sign-in code").children(code),
                    h.div.class("button-row").children(open, cancel(h)),
                  ),
                model.opened
                  ? waiting(h, `Code copied. Paste it on the ${site} page and approve.`)
                  : h.p
                      .class("cred-hint")
                      .children(
                        "Device code sign-in must be on in ChatGPT, under Settings, Security.",
                      ),
              );

          // Browser sign-in that ends with a code to paste back (Claude, Antigravity).
          return h.div.class("cred-flow").children(
            h.div.class("button-row").children(open, cancel(h)),
            need === null
              ? waiting(h, `Approve in the ${site} tab.`)
              : h.form
                  .class("cred-key-row", !model.opened && "muted")
                  .on("submit", AuthFlowMessage.SubmittedAnswer(), { preventDefault: true })
                  .children(
                    h.input
                      .attr("type", "text")
                      .attr("autocomplete", "off")
                      .attr("spellcheck", "false")
                      .attr("aria-label", "Code from the sign-in page")
                      .attr("placeholder", `Paste the code ${site} shows you`)
                      .value(model.answer)
                      .on("input", ({ value: text }) =>
                        AuthFlowMessage.ChangedAnswer({ value: text }),
                      ),
                    model.sent
                      ? waiting(h, "Checking")
                      : h.button
                          .class("button")
                          .attr("type", "submit")
                          .disabled(model.answer.trim() === "")
                          .children("Save"),
                  ),
            tokenLink,
          );
        },
      }),
  })
  .pipe(Component.provide([AuthFeed.layer, AnswerAuth.layer, RefreshCredentials.layer]));

/* ---------- Credentials page ---------- */

/** What to warm for a provider: its first credential that needs a sign-in, or a new one. */
const warmArgs = (
  provider: Provider,
  result: AsyncResult.AsyncResult<ReadonlyArray<Credential>, unknown>,
) => {
  if (!AsyncResult.isSuccess(result)) return undefined;

  const mine = result.value.filter((credential) => credential.provider === provider);

  if (mine.length === 0) return { provider };

  const stale = mine.find((credential) => credential.status !== "active");

  return stale === undefined ? undefined : { provider, credentialId: stale.id };
};

const Message = UiSchema.TaggedEnum({
  ClickedSignIn: {
    provider: Provider,
    renew: Schema.String,
    label: Schema.String,
    method: Schema.Literals(["browser", "token"]),
  },
  ClickedOpenRouter: { renew: Schema.String },
  ClosedSignIn: { card: Schema.String },
  /** Shows or hides what is under an account's row. */
  Toggled: { name: Schema.String },
  ClickedRemove: { id: Schema.String },
  Removed: {},
  OpenRouterSaved: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Method = Schema.Literals(["browser", "token"]);

const SignIn = Schema.Struct({
  provider: Provider,
  /** The card it belongs to: a credential id, or "" for a new one. */
  renew: Schema.String,
  /** The credential the sign-in runs on: a warmed id when there is one. */
  startOn: Schema.String,
  label: Schema.String,
  method: Method,
  attempt: Schema.Number,
});

type SignIn = typeof SignIn.Type;

/** The card a sign-in belongs to: its credential, or the provider's empty card. */
const cardOf = (provider: Provider, renew: string) => (renew === "" ? `new:${provider}` : renew);

const cardOfSignIn = (signIn: SignIn) => cardOf(signIn.provider, signIn.renew);

type Status = { readonly text: string; readonly tone: "plain" | "ok" | "signal" };

export const statusView = <M>(h: Html.H<M>, status: Status) =>
  h.span
    .class("cred-status", status.tone)
    .children(status.tone === "ok" ? icon(h, "check", 14, 2.2) : null, status.text);

const head = (h: H, provider: Provider, right: View.Content<Msg, ApiClient>) =>
  h.div
    .class("cred-head")
    .children(
      providerLogo(h, provider),
      h.div
        .class("cred-name")
        .children(
          h.div.class("cred-title").children(providerName[provider]),
          h.div.class("cred-sub").children(providerAbout[provider]),
        ),
      h.div.class("cred-side").children(right),
    );

const flow = (h: H, signIn: SignIn) =>
  AuthFlow(h, {
    key: `auth-${cardOfSignIn(signIn)}-${signIn.attempt}`,
    props: {
      provider: signIn.provider,
      label: signIn.label,
      renew: signIn.startOn,
      method: signIn.method,
      team: false,
      attempt: signIn.attempt,
    },
    onEmit: {
      Closed: () => Message.ClosedSignIn({ card: cardOfSignIn(signIn) }),
      Finished: () => Message.ClosedSignIn({ card: cardOfSignIn(signIn) }),
      Retry: () =>
        Message.ClickedSignIn({
          provider: signIn.provider,
          renew: signIn.renew,
          label: signIn.label,
          method: signIn.method,
        }),
    },
  });

export const statusOf = (credential: Credential, now: number): Status => {
  if (credential.status === "failed")
    return {
      text: credential.provider.endsWith("-key") ? "Key stopped working" : "Not signed in",
      tone: "signal",
    };

  if (credential.status === "expiring" && credential.expiresAt !== null)
    return { text: `Ends in ${daysLeft(credential.expiresAt, now)} days`, tone: "signal" };

  return { text: "Connected", tone: "ok" };
};

/** Connect, or connect again: OpenRouter goes to its own consent page, the rest sign in here. */
const connect = (
  h: H,
  provider: Provider,
  renew: string,
  label: string,
  text: string,
  primary = true,
) =>
  h.button
    .class("button", primary && "button-primary")
    .on(
      "click",
      provider === "openrouter-key"
        ? Message.ClickedOpenRouter({ renew })
        : Message.ClickedSignIn({ provider, renew, label, method: "browser" }),
    )
    .children(text);

/** OpenRouter's fallback: paste a key by hand instead of the consent page. */
const pasteKey = (h: H, renew: string, label: string) =>
  h.button
    .class("cred-alt")
    .on(
      "click",
      Message.ClickedSignIn({ provider: "openrouter-key", renew, label, method: "browser" }),
    )
    .children("Paste a key instead");

/** Claude's fallback: a token from `claude setup-token` run on the owner's own machine. */
const pasteToken = (h: H, renew: string, label: string) =>
  h.button
    .class("cred-alt")
    .on(
      "click",
      Message.ClickedSignIn({ provider: "claude-subscription", renew, label, method: "token" }),
    )
    .children("Paste a token from claude setup-token");

/** The fallback link under a card that needs a sign-in, where the provider has one. */
const fallbacks: Partial<Record<Provider, typeof pasteKey>> = {
  "openrouter-key": pasteKey,
  "claude-subscription": pasteToken,
};

const fallback = (h: H, provider: Provider, renew: string, label: string) =>
  fallbacks[provider]?.(h, renew, label) ?? null;

const credentialCard = (
  h: H,
  credential: Credential,
  signIns: ReadonlyArray<SignIn>,
  now: number,
): View.Content<Msg, ApiClient> => {
  const provider = credential.provider;
  const signIn = signIns.find((one) => one.renew === credential.id) ?? null;
  const active = signIn !== null;
  const status = statusOf(credential, now);
  const key = provider.endsWith("-key");

  const actions =
    status.tone === "ok"
      ? h.button
          .class("button button-quiet button-small")
          .on("click", Message.ClickedRemove({ id: credential.id }))
          .children("Disconnect")
      : connect(
          h,
          provider,
          credential.id,
          credential.label,
          credential.status === "failed" ? (key ? "Reconnect" : "Sign in again") : "Renew",
        );

  return h.div
    .key(credential.id)
    .class("cred-card", active && "active")
    .children(
      head(
        h,
        provider,
        active
          ? statusView(h, { text: "Waiting for you", tone: "signal" })
          : h.div.class("cred-side-row").children(statusView(h, status), actions),
      ),
      credential.label !== "" && credential.label !== providerName[provider]
        ? h.div.class("cred-label").children(credential.label)
        : null,
      signIn === null ? null : flow(h, signIn),
      !active && status.tone !== "ok"
        ? fallback(h, provider, credential.id, credential.label)
        : null,
    );
};

const emptyCard = (
  h: H,
  provider: Provider,
  signIns: ReadonlyArray<SignIn>,
): View.Content<Msg, ApiClient> => {
  const signIn = signIns.find((one) => one.renew === "" && one.provider === provider) ?? null;
  const active = signIn !== null;

  return h.div
    .key(`empty-${provider}`)
    .class("cred-card", active && "active")
    .children(
      head(
        h,
        provider,
        active
          ? statusView(h, { text: "Waiting for you", tone: "signal" })
          : connect(h, provider, "", providerName[provider], "Connect"),
      ),
      signIn === null ? null : flow(h, signIn),
      active ? null : fallback(h, provider, "", providerName[provider]),
    );
};

const accountRow = (
  h: H,
  account: (typeof accounts)[number],
  credentials: ReadonlyArray<Credential>,
  signIns: ReadonlyArray<SignIn>,
  open: boolean,
  now: number,
) => {
  const mine = credentials.filter((item) => account.providers.includes(item.provider));
  const waits = signIns.some((one) => account.providers.includes(one.provider));
  const broken = mine.find((item) => statusOf(item, now).tone !== "ok");
  const [only] = account.providers;
  const several = account.providers.length > 1;

  const sub =
    mine.length === 0
      ? account.about
      : broken === undefined
        ? [...new Set(mine.map((item) => connectedAs[item.provider]))].join(" and ")
        : `${several ? `${connectedAs[broken.provider]}: ` : ""}${statusOf(broken, now).text}`;

  const manage = (text: string, look: string) =>
    h.button
      .class("button", look)
      .attr("type", "button")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", Message.Toggled({ name: account.name }))
      .children(text);

  const shown = open || waits;

  return h.div
    .key(account.name)
    .class("st-item", shown && "open")
    .children(
      settingsRow<Msg, ApiClient>(
        h,
        { label: account.name, sub, lead: providerLogo(h, only) },
        broken !== undefined && !shown
          ? connect(
              h,
              broken.provider,
              broken.id,
              broken.label,
              broken.status === "failed"
                ? broken.provider.endsWith("-key")
                  ? "Reconnect"
                  : "Sign in again"
                : "Renew",
            )
          : null,
        mine.length > 0
          ? manage(open ? "Done" : "Manage", "button-quiet")
          : waits
            ? null
            : several
              ? manage(open ? "Close" : "Connect", open ? "button-quiet" : "")
              : connect(h, only, "", providerName[only], "Connect", false),
      ),
      shown
        ? h.div.class("st-under cred-list").children(
            account.providers.flatMap((provider) => {
              const saved = mine.filter((item) => item.provider === provider);

              if (saved.length > 0)
                return saved.map((credential) => credentialCard(h, credential, signIns, now));

              return [emptyCard(h, provider, signIns)];
            }),
          )
        : mine.length === 0 && !several
          ? fallback(h, only, "", providerName[only])
          : null,
    );
};

/** Settings > Models: the accounts that run the agents. */
export const CredentialsPage = Html.component({
  name: "CredentialsPage",
  // One sign-in a card: a sign-in with one provider leaves the others running.
  model: Schema.Struct({
    signIns: Schema.Array(SignIn),
    attempt: Schema.Number,
    /** The account whose sign-ins show under its row. */
    open: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    credentials: { query: ListCredentials, args: () => ({}) },
    // A return from OpenRouter's consent page saves the key with no further step.
    openRouter: {
      query: FinishOpenRouter,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value.phase === "done"
          ? Message.OpenRouterSaved()
          : undefined,
    },
    // Claude and Antigravity sign in inside a workspace: start it now, so Connect opens at once.
    warmClaude: {
      query: WarmSignIn,
      args: ($) => warmArgs("claude-subscription", $.queries.credentials),
    },
    warmAgy: {
      query: WarmSignIn,
      args: ($) => warmArgs("antigravity-subscription", $.queries.credentials),
    },
  },
})
  .make({
    init: () => ({ signIns: [], attempt: 0, open: null }),
    update: {
      ClickedSignIn: ($, { provider, renew, label, method }) => {
        const warmQuery: Partial<Record<Provider, typeof $.queries.warmClaude>> = {
          "claude-subscription": $.queries.warmClaude,
          "antigravity-subscription": $.queries.warmAgy,
        };

        const result = warmQuery[provider];
        const warmed = result === undefined ? null : AsyncResult.getOrElse(result, () => null);

        // A warmed id is the card's own credential, or the one kept for a new sign-in.
        const startOn =
          method === "browser" && warmed !== null && (renew === "" || warmed === renew)
            ? warmed
            : renew;

        return $.evolve({
          attempt: (n) => n + 1,
          signIns: (open) => [
            ...open.filter((one) => cardOfSignIn(one) !== cardOf(provider, renew)),
            { provider, renew, startOn, label, method, attempt: $.model.attempt + 1 },
          ],
        });
      },
      ClickedOpenRouter: ($, { renew }) =>
        $.run(StartOpenRouter.make({ renew }).pipe(Command.asNoop)),
      ClosedSignIn: ($, { card }) =>
        $.evolve({ signIns: (open) => open.filter((one) => cardOfSignIn(one) !== card) }),
      ClickedRemove: ($, { id }) =>
        $.run(
          DeleteCredential.make({ credentialId: CredentialId.make(id) }).pipe(
            Command.match({
              onSuccess: () => Message.Removed(),
              onFailure: () => Message.Removed(),
            }),
          ),
        ),
      Toggled: ($, { name }) => $.evolve({ open: (open) => (open === name ? null : name) }),
      Removed: ($) => $.model,
      OpenRouterSaved: ($) => $.run(RefreshCredentials.make({}).pipe(Command.asNoop)),
    },
    view: (h, model) => {
      const credentials = AsyncResult.getOrElse(
        h.queries.credentials,
        (): ReadonlyArray<Credential> => [],
      );

      const openRouter = AsyncResult.getOrElse(h.queries.openRouter, () => null);

      const now = Date.now();

      return h.div.class("st-page").children(
        openRouter !== null && openRouter.phase === "working"
          ? h.div.class("cred-banner").children(spinner(h, 14), "Saving your OpenRouter key…")
          : null,
        openRouter !== null && openRouter.phase === "failed"
          ? h.div
              .class("cred-banner bad")
              .attr("role", "alert")
              .children(`OpenRouter did not connect: ${openRouter.message}`)
          : null,
        settingsSection<Msg, ApiClient>(
          h,
          "Accounts",
          // Before the answer, each account would look as if it was not connected.
          ...(AsyncResult.isInitial(h.queries.credentials)
            ? [h.p.class("st-note").children("Loading")]
            : accounts.map((account) =>
                accountRow(
                  h,
                  account,
                  credentials,
                  model.signIns,
                  model.open === account.name,
                  now,
                ),
              )),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListCredentials.layer,
      DeleteCredential.layer,
      FinishOpenRouter.layer,
      WarmSignIn.layer,
      RefreshCredentials.layer,
    ]),
  );
