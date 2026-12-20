import type { Credential } from "@farstep/contract/Credential";
import { ProjectId } from "@farstep/contract/Ids";
import type { Notification, ThreadSummary } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AskNotifications } from "../client/Feeds.ts";
import { ListCredentials, ListNotifications, ListThreads } from "../client/Rpc.ts";
import { Push, pushPermission } from "../client/Theme.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName } from "../ui/Icons.ts";
import { ago, providerName } from "../ui/View.ts";

const SEEN_KEY = "farstep.notificationsSeen";

/** When the owner last marked the inbox read. */
export const seenAt = () => Number(globalThis.localStorage.getItem(SEEN_KEY) ?? "0") || 0;

const MarkSeen = Command.make("farstep/MarkSeen", { args: { at: Schema.Number } }, ({ at }) =>
  Effect.sync(() => globalThis.localStorage.setItem(SEEN_KEY, String(at))),
);

const Filter = Schema.Literals(["all", "waiting", "ready"]);

type Filter = typeof Filter.Type;

const filterLabel: Record<Filter, string> = {
  all: "All",
  waiting: "Waiting",
  ready: "Ready",
};

const Message = UiSchema.TaggedEnum({
  PickedFilter: { filter: Filter },
  ClickedMarkRead: {},
  ClickedPush: {},
  AskedPush: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/** One inbox row: a notification or a credential about to expire. */
type Item = {
  readonly id: string;
  readonly kind: "waiting" | "ready" | "expiring";
  readonly glyph: IconName | "dot";
  readonly title: string;
  readonly body: string;
  readonly at: number;
  /** "2m", or "" when the time says nothing useful. */
  readonly when: string;
  readonly action: { readonly label: string; readonly href: string; readonly external: boolean };
};

const DAY = 86_400_000;

const fromNotification = (
  notification: Notification,
  threads: ReadonlyArray<ThreadSummary>,
  now: number,
): Item => {
  const thread = threads.find((item) => item.id === notification.threadId);

  const threadHref = AppRoute.Thread.href({
    params: { projectId: notification.projectId, threadId: notification.threadId },
  });

  if (notification.kind === "ReadyForReview")
    return {
      id: notification.id,
      kind: "ready",
      glyph: "ready",
      title: notification.title,
      body: notification.body,
      at: notification.at,
      when: ago(notification.at, now),
      action: { label: "Review", href: threadHref, external: false },
    };

  const reauth = thread?.state === "WaitingOnYou" ? thread.reauthUrl : null;

  return {
    id: notification.id,
    kind: "waiting",
    glyph: reauth === null || reauth === undefined ? "dot" : "failed",
    title: notification.title,
    body: notification.body,
    at: notification.at,
    when: ago(notification.at, now),
    action:
      reauth === null || reauth === undefined
        ? { label: "Open", href: threadHref, external: false }
        : { label: "Sign in", href: reauth, external: reauth.startsWith("http") },
  };
};

const fromCredential = (credential: Credential, now: number): Item | null => {
  if (credential.expiresAt === null) return null;

  const days = Math.round((credential.expiresAt - now) / DAY);

  if (days > 30 && credential.status !== "expiring") return null;

  const name = credential.label || providerName[credential.provider];

  return {
    id: `expiry-${credential.id}`,
    kind: "expiring",
    glyph: "clock",
    title: days <= 0 ? `${name} token expired` : `${name} token expires in ${days} days`,
    body: "Renew it to keep threads on it running.",
    at: Math.min(now, credential.expiresAt - 30 * DAY),
    when: "",
    action: { label: "Renew", href: AppRoute.Settings.href(), external: false },
  };
};

const row = (h: H, item: Item, unread: boolean) =>
  h.div
    .key(item.id)
    .class("inbox-row", unread && "unread")
    .children(
      h.span
        .class("inbox-glyph", `inbox-${item.kind}`)
        .children(item.glyph === "dot" ? h.span.class("dot-signal") : icon(h, item.glyph, 17)),
      h.div
        .class("inbox-text")
        .children(
          h.div.class("inbox-title").children(item.title),
          h.div.class("inbox-body").children(item.body),
        ),
      h.span.class("inbox-time").children(item.when),
      h.a
        .class("button button-small")
        .attr("href", item.action.href)
        .attr("target", item.action.external ? "_blank" : undefined)
        .attr("rel", item.action.external ? "noreferrer" : undefined)
        .children(item.action.label),
    );

export const NotificationsPage = Html.component({
  name: "NotificationsPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({ filter: Filter, seen: Schema.Number, push: Push }),
  message: Message,
  queries: {
    notifications: { query: ListNotifications, args: () => ({}) },
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    credentials: { query: ListCredentials, args: () => ({}) },
  },
})
  .make({
    init: () => ({ filter: "all" as const, seen: seenAt(), push: pushPermission() }),
    update: {
      PickedFilter: ($, { filter }) => $.evolve({ filter }),
      ClickedMarkRead: ($) => {
        const at = Date.now();

        return $.evolve({ seen: at }).run(MarkSeen.make({ at }).pipe(Command.asNoop));
      },
      ClickedPush: ($) =>
        $.run(AskNotifications.make().pipe(Command.map(() => Message.AskedPush()))),
      AskedPush: ($) => $.evolve({ push: pushPermission() }),
    },
    view: (h, model) => {
      const now = Date.now();

      const notifications = AsyncResult.getOrElse(
        h.queries.notifications,
        (): ReadonlyArray<Notification> => [],
      );

      const threads = AsyncResult.getOrElse(
        h.queries.threads,
        (): ReadonlyArray<ThreadSummary> => [],
      );

      const credentials = AsyncResult.getOrElse(
        h.queries.credentials,
        (): ReadonlyArray<Credential> => [],
      );

      const items: Array<Item> = [];

      /* Newest notification per thread and kind, plus threads that need you now with none yet. */
      const seenKeys = new Set<string>();

      for (const notification of notifications.toSorted((a, b) => b.at - a.at)) {
        const key = `${notification.threadId}:${notification.kind}`;

        if (notification.projectId !== h.props.projectId || seenKeys.has(key)) continue;

        seenKeys.add(key);
        items.push(fromNotification(notification, threads, now));
      }

      for (const thread of threads) {
        if (thread.state !== "WaitingOnYou" && thread.state !== "ReadyForReview") continue;

        if (seenKeys.has(`${thread.id}:${thread.state}`)) continue;

        items.push(
          fromNotification(
            {
              id: `now-${thread.id}`,
              kind: thread.state,
              projectId: thread.projectId,
              threadId: thread.id,
              title: thread.title,
              body:
                thread.state === "WaitingOnYou"
                  ? (thread.waitingReason ?? "Waiting on you.")
                  : (thread.report?.summary ?? "Ready for review."),
              at: thread.updatedAt,
            },
            threads,
            now,
          ),
        );
      }

      for (const credential of credentials) {
        const item = fromCredential(credential, now);

        if (item !== null) items.push(item);
      }

      const shown = items
        .filter(
          (item) =>
            model.filter === "all" ||
            (model.filter === "waiting" && item.kind !== "ready") ||
            (model.filter === "ready" && item.kind === "ready"),
        )
        .toSorted((a, b) => b.at - a.at);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div
            .class("page-head-text")
            .children(
              h.h1.class("page-title").children("Notifications"),
              h.p
                .class("page-sub")
                .children("You hear about threads that wait on you or are ready for review."),
            ),
          h.button
            .class("button")
            .disabled(!items.some((item) => item.at > model.seen))
            .on("click", Message.ClickedMarkRead())
            .children("Mark all read"),
        ),
        h.div.class("inbox-bar").children(
          h.div
            .class("segmented")
            .attr("role", "tablist")
            .attr("aria-label", "Filter")
            .children(
              Filter.literals.map((filter) =>
                h.button
                  .key(filter)
                  .class("segment", model.filter === filter && "selected")
                  .attr("role", "tab")
                  .attr("aria-selected", model.filter === filter ? "true" : "false")
                  .on("click", Message.PickedFilter({ filter }))
                  .children(filterLabel[filter]),
              ),
            ),
          h.div.class("push-toggle").children(
            h.span.children("Push to this device"),
            h.button
              .class("switch", model.push === "granted" && "on")
              .attr("role", "switch")
              .attr("aria-checked", model.push === "granted" ? "true" : "false")
              .attr("aria-label", "Push to this device")
              .disabled(model.push !== "default")
              .attr(
                "title",
                model.push === "denied" ? "Blocked in the browser settings" : undefined,
              )
              .on("click", Message.ClickedPush())
              .children(h.span.class("switch-knob")),
          ),
        ),
        shown.length === 0
          ? h.div
              .class("empty")
              .children(
                h.h2.children("Nothing new"),
                h.p.children(
                  "When a thread waits on you or opens a pull request, it shows up here.",
                ),
              )
          : h.div.class("inbox").children(shown.map((item) => row(h, item, item.at > model.seen))),
      );
    },
  })
  .pipe(Component.provide([ListNotifications.layer, ListThreads.layer, ListCredentials.layer]));
