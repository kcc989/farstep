import { AuthStep, Credential, Provider } from "@farstep/contract/Credential";
import { AuthSessionId, CredentialId, ThreadId } from "@farstep/contract/Ids";
import {
  Entry,
  Notification as NotificationSchema,
  ThreadEvent,
  ThreadSummary,
} from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Query, UiRpc } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";

/** A thread as the client shows it: the summary and the transcript so far. */
export const ThreadView = Schema.Struct({
  summary: Schema.NullOr(ThreadSummary),
  entries: Schema.Array(Entry),
});

export type ThreadView = typeof ThreadView.Type;

const empty: ThreadView = { summary: null, entries: [] };

/** The answer that is being written now, kept apart from the stored entries. */
interface LiveDraft {
  readonly entryId: string;
  readonly at: number;
  readonly text: string;
}

/** A view plus the partial answer. Only `shownView` of it goes to the page. */
export interface LiveView {
  readonly view: ThreadView;
  readonly draft: LiveDraft | null;
}

export const emptyLive: LiveView = { view: empty, draft: null };

/**
 * Fold one live event into the view and the partial answer. Any entry with the id of the
 * partial answer, or a later one, ends it: the stored entry has the complete text.
 */
export const applyLive = (live: LiveView, event: ThreadEvent): LiveView => {
  const view = applyEvent(live.view, event);

  return ThreadEvent.match(event, {
    Summary: () => ({ view, draft: live.draft }),
    Rewound: () => ({ view, draft: null }),
    Appended: ({ entry }) => ({
      view,
      draft:
        live.draft !== null && Number(entry.id) >= Number(live.draft.entryId) ? null : live.draft,
    }),
    Delta: ({ entryId, text, offset }) => {
      // A repeat for an entry that is already stored says nothing new.
      if (view.entries.some((entry) => Number(entry.id) >= Number(entryId))) return live;

      const before = live.draft?.entryId === entryId ? live.draft : null;

      return {
        view,
        draft: {
          entryId,
          at: before?.at ?? Date.now(),
          text: (before?.text ?? "").slice(0, offset) + text,
        },
      };
    },
  });
};

/** What the page shows: the stored entries, then the partial answer as one more entry. */
export const shownView = ({ view, draft }: LiveView): ThreadView =>
  draft === null || draft.text === ""
    ? view
    : {
        ...view,
        entries: [
          ...view.entries,
          Entry.cases.Assistant.make({ id: draft.entryId, at: draft.at, text: draft.text }),
        ],
      };

/**
 * Fold one live event into the view. Replays after a reconnect are deduplicated by entry id;
 * a rewind drops its entry and every later one.
 */
export const applyEvent = (view: ThreadView, event: ThreadEvent): ThreadView =>
  ThreadEvent.match(event, {
    Summary: ({ thread }) => ({ ...view, summary: thread }),
    Appended: ({ entry }) =>
      view.entries.some((existing) => existing.id === entry.id)
        ? view
        : { ...view, entries: [...view.entries, entry] },
    Delta: () => view,
    Rewound: ({ from }) => {
      const index = view.entries.findIndex((entry) => entry.id === from);

      return index === -1 ? view : { ...view, entries: view.entries.slice(0, index) };
    },
  });

/**
 * The live transcript of one thread. The server replays the transcript and
 * then streams new entries; a dropped connection reconnects with backoff and
 * keeps showing the last view.
 */
export class ThreadFeed extends Query.StreamService<ThreadFeed>()("farstep/ThreadFeed", {
  args: { threadId: ThreadId },
  success: ThreadView,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ threadId }) =>
        UiRpc.wrapStream(client.WatchThread({ threadId })).pipe(
          Stream.tapError(() => Query.reconnecting),
          Stream.retry(
            Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("10 seconds")]),
          ),
          Stream.orDie,
          Stream.mapAccum(
            () => emptyLive,
            (live, event) => {
              const next = applyLive(live, event);

              return [next, [shownView(next)]] as const;
            },
          ),
        );
    }),
  );
}

export const SendResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

/** Answer a sign-in step that needs input (an API key or a code). */
export class AnswerAuth extends Command.Service<AnswerAuth>()("farstep/AnswerAuth", {
  args: { sessionId: AuthSessionId, text: Schema.String },
  success: SendResult,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ sessionId, text }) =>
        client.AuthInput({ sessionId, text }).pipe(
          Effect.match({
            onSuccess: () => ({ ok: true, error: null }),
            onFailure: (error) => ({ ok: false, error: String(error) }),
          }),
        );
    }),
  );
}

/** A sign-in as the client shows it: the link, the code, a pending question, the result. */
export const AuthView = Schema.Struct({
  url: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  /** Where to say "poll now" while a code is shown, when the server takes it. */
  codeSession: Schema.NullOr(AuthSessionId),
  need: Schema.NullOr(
    Schema.Struct({ sessionId: AuthSessionId, prompt: Schema.String, secret: Schema.Boolean }),
  ),
  done: Schema.NullOr(Credential),
  failed: Schema.NullOr(Schema.String),
  progress: Schema.NullOr(Schema.String),
});

export type AuthView = typeof AuthView.Type;

const noAuth: AuthView = {
  url: null,
  code: null,
  codeSession: null,
  need: null,
  done: null,
  failed: null,
  progress: null,
};

const applyStep = (view: AuthView, step: AuthStep): AuthView =>
  AuthStep.match(step, {
    Progress: ({ message }) => ({ ...view, progress: message }),
    OpenUrl: ({ url }) => ({ ...view, url, progress: null }),
    ShowCode: ({ url, code, sessionId }) => ({
      ...view,
      url,
      code,
      codeSession: sessionId ?? null,
      progress: null,
    }),
    NeedInput: ({ sessionId, prompt, secret }) => ({
      ...view,
      need: { sessionId, prompt, secret },
    }),
    Done: ({ credential }) => ({ ...view, need: null, done: credential }),
    Failed: ({ reason }) => ({ ...view, need: null, failed: reason }),
  });

/** How many times a cut browser sign-in starts again by itself, and the pause before each. */
const AUTH_RETRIES = 2;

const RETRY_GAP = "1 second";

/** One in-app sign-in. `attempt` makes each try its own stream. */
export class AuthFeed extends Query.StreamService<AuthFeed>()("farstep/AuthFeed", {
  args: {
    provider: Provider,
    label: Schema.String,
    /** The credential to sign in again, or "" for a new one. */
    renew: Schema.String,
    /** "token" pastes a token from `claude setup-token`; "browser" signs in on the provider's page. */
    method: Schema.Literals(["browser", "token"]),
    attempt: Schema.Number,
  },
  success: AuthView,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      /**
       * One run of the sign-in. A browser sign-in whose stream is cut with no result (a deploy
       * restarts the server side) starts again on the same credential: the server joins the
       * vendor CLI still running, so the same page and code go on.
       */
      const run = (
        provider: Provider,
        label: string,
        method: "browser" | "token",
        credential: string,
        retries: number,
      ): Stream.Stream<AuthStep> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const session = yield* Ref.make(credential);
            const cut = yield* Ref.make("The sign-in stopped before it finished. Try again.");

            const over = yield* Ref.make(false);

            const after = Effect.gen(function* () {
              if (yield* Ref.get(over)) return Stream.empty;

              const id = yield* Ref.get(session);

              if (method === "browser" && retries > 0 && id !== "") {
                return run(provider, label, method, id, retries - 1).pipe(
                  Stream.onStart(Effect.sleep(RETRY_GAP)),
                );
              }

              // A stream that ends with no result must not leave the sign-in spinning.
              return Stream.make(AuthStep.cases.Failed.make({ reason: yield* Ref.get(cut) }));
            });

            return UiRpc.wrapStream(
              client.StartAuth(
                credential === ""
                  ? { provider, label, method }
                  : { provider, label, method, credentialId: CredentialId.make(credential) },
              ),
            ).pipe(
              Stream.tap((step) =>
                AuthStep.isAnyOf(["Done", "Failed"])(step)
                  ? Ref.set(over, true)
                  : AuthStep.isAnyOf(["NeedInput", "ShowCode"])(step) &&
                      step.sessionId !== undefined
                    ? Ref.set(session, step.sessionId)
                    : Effect.void,
              ),
              Stream.catch((error) =>
                Stream.fromEffect(Ref.set(cut, String(error))).pipe(Stream.drain),
              ),
              Stream.concat(Stream.unwrap(after)),
            );
          }),
        );

      return ({ provider, label, renew, method }) =>
        run(provider, label, method, renew, AUTH_RETRIES).pipe(
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
          Stream.mapAccum(
            () => noAuth,
            (view, step) => {
              const next = applyStep(view, step);

              return [next, [next]] as const;
            },
          ),
        );
    }),
  );
}

/** Ask once for permission to show system notifications. */
export const AskNotifications = Command.make("farstep/AskNotifications", {}, () =>
  Effect.promise(async () => {
    if (!("Notification" in globalThis) || Notification.permission !== "default") return;

    await Notification.requestPermission();
  }),
);

const show = (notification: typeof NotificationSchema.Type) =>
  Effect.sync(() => {
    if (!("Notification" in globalThis) || Notification.permission !== "granted") return;

    if (document.visibilityState === "visible" && document.hasFocus()) return;

    const shown = new globalThis.Notification(notification.title, {
      body: notification.body,
      tag: notification.id,
    });

    shown.addEventListener("click", () => {
      globalThis.focus();
      globalThis.location.assign(`/p/${notification.projectId}/t/${notification.threadId}`);
    });
  });

/** WaitingOnYou and ReadyForReview events as system notifications; the count since load. */
export class NotificationFeed extends Query.StreamService<NotificationFeed>()(
  "farstep/NotificationFeed",
  { success: Schema.Number },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return () =>
        client.WatchNotifications().pipe(
          Stream.tap(show),
          Stream.retry(Schedule.spaced("5 seconds")),
          Stream.orDie,
          Stream.mapAccum(
            () => 0,
            (count) => [count + 1, [count + 1]] as const,
          ),
        );
    }),
  );
}
