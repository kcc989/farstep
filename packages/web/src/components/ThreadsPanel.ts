import type { ArtifactSummary } from "@farstep/contract/Artifact";
import type { CheckSummary } from "@farstep/contract/Checks";
import { openChangeOf, storedCommits } from "@farstep/contract/ChangeStatus";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { isForReview, isUnread } from "@farstep/contract/Inbox";
import { hasOpenChange } from "@farstep/contract/Issue";
import {
  allowedLabel,
  EMPTY_MERGES,
  isBroken,
  type MergeRecord,
  type Merges,
} from "@farstep/contract/Merge";
import type { Review } from "@farstep/contract/ReviewAgent";
import { isAside, type ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ContextMenu, type ContextMenuParts } from "effect/ui/kit";
import * as Effect from "effect/Effect";
import { readDraft } from "../client/Drafts.ts";
import {
  AnswerBrokenMerge,
  DeleteThread,
  GetMerges,
  GetThreadShare,
  GrantMerges,
  HideAttachments,
  ListArtifacts,
  ListChecks,
  ListReviews,
  ListThreads,
  QueueMerge,
  RemindThread,
  RenameThread,
  ResolveThread,
  ShareThread,
  StarThread,
  UnshareThread,
} from "../client/Rpc.ts";
import { ForgetMessages } from "../client/Transcripts.ts";
import { AppRoute } from "../routes.ts";
import { changeLine } from "../ui/ChangeLine.ts";
import { icon, stateGlyph } from "../ui/Icons.ts";
import { shareSheet } from "../ui/ShareSheet.ts";
import {
  reminderText,
  reminderTimes,
  threadMenuItems,
  threadMenuKey,
  threadMenuPanel,
  type ThreadMenuState,
} from "../ui/ThreadMenu.ts";
import { ago } from "../ui/View.ts";
import { FocusField } from "./Focus.ts";
import { grantText, mergeFailure } from "./Merging.ts";

/**
 * The threads of a project by whose turn it is: the person's first. The merge queue has no list of
 * its own: what it does with a change stands on the row of the thread that made it.
 */

const Filter = Schema.Literals(["open", "waiting", "resolved"]);

type Filter = typeof Filter.Type;

const filterLabel: Record<Filter, string> = {
  open: "Open",
  waiting: "Needs you",
  resolved: "Resolved",
};

const Side = Schema.NullOr(Schema.Literals(["share", "remind"]));

const PanelMessage = UiSchema.TaggedEnum({
  ChangedQuery: { query: Schema.String },
  ToggledFilter: {},
  PickedFilter: { filter: Filter },
  ToggledFold: { group: Schema.Literals(["idle", "aside"]), open: Schema.Boolean },
  ToggledRecords: {},
  ClickedThread: { threadId: Schema.String },
  ClickedPage: { artifactId: Schema.String, version: Schema.Number },
  Queued: { threadId: Schema.String, on: Schema.Boolean },
  Answered: { recordId: Schema.String, answer: Schema.Literals(["revert", "dismiss"]) },
  EndedGrant: {},
  OpenedMenu: { threadId: Schema.String },
  ClosedMenu: {},
  ToggledSide: { side: Side },
  Picked: { value: Schema.String },
  ChangedName: { name: Schema.String },
  SubmittedName: {},
  CancelledName: {},
  FinishedReminder: { threadId: Schema.String },
  Deleted: { threadId: Schema.String },
  ClosedShare: {},
  ClickedMakeLink: {},
  ClickedUnshare: {},
  ClickedCopyLink: { url: Schema.String },
  Saved: { error: Schema.NullOr(Schema.String) },
});

const PanelEvents = UiSchema.TaggedEnum({
  Opened: { threadId: ThreadId },
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
  Deleted: { threadId: Schema.String },
});

type Msg = typeof PanelMessage.Type;

type H = Html.H<Msg>;

const GROUPS = ["waiting", "review", "unread", "working", "idle", "aside"] as const;

type Group = (typeof GROUPS)[number];

const groupLabel: Record<Group, string> = {
  waiting: "Waiting on you",
  review: "Ready for review",
  unread: "Unread messages",
  working: "Working",
  idle: "Idle",
  aside: "Reminder set",
};

const groupOf = (thread: ThreadSummary, queue: Merges["queue"]): Group => {
  if (isAside(thread)) return "aside";

  if (thread.state === "WaitingOnYou") return "waiting";

  if (isForReview(thread, queue)) return "review";

  if (thread.reminder?.due === true) return "waiting";

  if (
    thread.state === "Working" ||
    thread.state === "Landing" ||
    queue.some((item) => item.threadId === thread.id)
  )
    return "working";

  return isUnread(thread, queue) ? "unread" : "idle";
};

/** Merges that broke the default branch, and no thread reverts them yet. */
const brokenOf = (merges: Merges) =>
  merges.records.filter((record) => isBroken(record) && record.revertThreadId === null);

/** What the person has to do, and what they only have to read. */
const NEED_YOU: ReadonlySet<Group> = new Set(["waiting", "review"]);

/** How many things in this project wait for the person: the rule of the inbox. */
export const needYou = (threads: ReadonlyArray<ThreadSummary>, merges: Merges) =>
  threads.filter(
    (thread) =>
      thread.kind === "worker" &&
      thread.state !== "Resolved" &&
      NEED_YOU.has(groupOf(thread, merges.queue)),
  ).length + brokenOf(merges).length;

/** How many answers in this project nobody has read. They ask for nothing. */
export const unreadIn = (threads: ReadonlyArray<ThreadSummary>, merges: Merges) =>
  threads.filter((thread) => thread.kind === "worker" && isUnread(thread, merges.queue)).length;

const saved = Command.match({
  onSuccess: () => PanelMessage.Saved({ error: null }),
  onFailure: (error: Error) => PanelMessage.Saved({ error: mergeFailure(error) }),
});

const savedOr = (error: string) =>
  Command.match({
    onSuccess: () => PanelMessage.Saved({ error: null }),
    onFailure: () => PanelMessage.Saved({ error }),
  });

const CopyLink = Command.make(
  "farstep/CopyThreadLink",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(url)).pipe(Effect.ignore),
);

/** With a size, the browser opens a window and not a tab. */
const OpenWindow = Command.make(
  "farstep/OpenThreadWindow",
  { args: { href: Schema.String } },
  ({ href }) =>
    Effect.sync(() => {
      globalThis.open(href, "_blank", "noopener,width=1100,height=820");
    }),
);

const ROW_ID = "thread-row-";

/** Beside the chat where there is room; else the link works as any other. */
const opens = (threadId: string) => (press: Html.PointerPayload) =>
  press.meta ||
  press.ctrl ||
  press.shift ||
  press.alt ||
  !globalThis.matchMedia("(min-width: 1100px) and (hover: hover)").matches
    ? undefined
    : PanelMessage.ClickedThread({ threadId });

const threadLink = (h: H, projectId: string, threadId: string, title: string) =>
  h.a
    .class("rail-thread-title")
    .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
    .attr("title", title)
    .on("click", opens(threadId), { preventDefault: true })
    .children(title);

const small = (h: H, label: string, message: Msg) =>
  h.button
    .key(label)
    .class("button rail-thread-button")
    .attr("type", "button")
    .on("click", message)
    .children(label);

interface Shown {
  readonly projectId: string;
  readonly merges: Merges;
  readonly checks: ReadonlyArray<CheckSummary>;
  readonly reviews: ReadonlyArray<Review>;
  readonly artifacts: ReadonlyArray<ArtifactSummary>;
  readonly now: number;
  /** The thread whose menu is open. */
  readonly menuFor: string | null;
  readonly renaming: { readonly threadId: string; readonly name: string } | null;
}

/** What the thread needs from the person, does now, or said in an answer to read. */
const lineOf = (thread: ThreadSummary, { held, queue }: Merges) => {
  if (thread.state === "WaitingOnYou") return thread.ask?.text ?? thread.waitingReason;

  if (thread.reminder?.due === true) return "You asked to be reminded.";

  return (
    queue.find((item) => item.threadId === thread.id)?.note ??
    held.find((item) => item.threadId === thread.id)?.reason ??
    thread.doing ??
    (isUnread(thread, queue) ? thread.report?.summary : null) ??
    null
  );
};

/** The change and the newest page of a thread, for its row. */
const attachedTo = (thread: ThreadSummary, shown: Shown) => ({
  change: hasOpenChange(thread)
    ? openChangeOf(thread, shown.checks, shown.reviews, shown.now)
    : null,
  page: shown.artifacts
    .filter((item) => item.threadId === thread.id)
    .toSorted((a, b) => b.updatedAt - a.updatedAt)[0],
});

const renameField = (h: H, name: string) =>
  h.form
    .class("rail-rename")
    .on("submit", PanelMessage.SubmittedName(), { preventDefault: true })
    .children(
      h.input
        .class("input rail-rename-input")
        .onMount(FocusField())
        .attr("aria-label", "Thread name")
        .attr("maxlength", "200")
        .value(name)
        .on("input", ({ value }) => PanelMessage.ChangedName({ name: value }))
        .on("blur", PanelMessage.SubmittedName())
        .on("keydown", ({ key }) => (key === "Escape" ? PanelMessage.CancelledName() : undefined)),
    );

const threadRow = (h: H, thread: ThreadSummary, shown: Shown, menu: ContextMenuParts) => {
  const { menuFor, merges, now, projectId, renaming } = shown;
  const signIn = thread.state === "WaitingOnYou" && thread.reauthUrl !== null;
  const draft = readDraft(thread.id).trim() !== "";
  const queued = merges.queue.find((item) => item.threadId === thread.id);
  const line = lineOf(thread, merges);
  const { change: open, page } = attachedTo(thread, shown);

  // The person said yes already: "Ready to merge" would ask for it once more.
  const change =
    queued !== undefined && open?.ready === true
      ? { ...open, status: "", tone: null, ready: false }
      : open;

  const aside = isAside(thread) ? thread.reminder : undefined;

  const chip =
    page === undefined
      ? null
      : h.button
          .key("page")
          .class("rail-thread-page")
          .attr("type", "button")
          .attr("title", page.title)
          .on("click", PanelMessage.ClickedPage({ artifactId: page.id, version: page.version }))
          .children(icon(h, "report", 13), h.span.children(page.title));

  if (renaming?.threadId === thread.id)
    return h.div
      .key(`rename-${thread.id}`)
      .class("rail-thread")
      .children(
        h.span.class("rail-thread-glyph").children(stateGlyph(h, thread.state, signIn)),
        renameField(h, renaming.name),
      );

  return (
    menu
      .trigger(h.div.attr("id", `${ROW_ID}${thread.id}`))
      .key(thread.id)
      .class("rail-thread", menuFor === thread.id && "rail-thread-on")
      // The link inside takes the focus.
      .attr("tabindex", "-1")
      .children(
        h.span
          .class("rail-thread-glyph")
          .children(
            queued === undefined
              ? stateGlyph(h, thread.state, signIn)
              : icon(h, queued.state === "merging" ? "merge" : "clock", 15, 2),
          ),
        h.div.class("rail-thread-text").children(
          h.div.class("rail-thread-head").children(
            threadLink(h, projectId, thread.id, thread.title),
            thread.starred === true
              ? h.span
                  .class("rail-thread-meta")
                  .attr("aria-label", "Pinned")
                  .children(icon(h, "pin", 13))
              : null,
            h.span
              .class("rail-thread-meta", signIn && aside === undefined && "signal")
              .children(
                aside !== undefined
                  ? reminderText(aside.at, now)
                  : signIn
                    ? "Sign in"
                    : draft
                      ? "Draft"
                      : ago(thread.updatedAt, now),
              ),
          ),
          line === null
            ? null
            : h.span.class("rail-thread-change").attr("title", line).children(line),
          thread.attachmentsHidden === true || (change === null && chip === null)
            ? null
            : h.div
                .class("rail-thread-foot")
                .children(change === null ? null : changeLine(h, change), chip),
        ),
        queued !== undefined
          ? small(h, "Take out", PanelMessage.Queued({ threadId: thread.id, on: false }))
          : change?.ready === true
            ? small(h, "Merge", PanelMessage.Queued({ threadId: thread.id, on: true }))
            : thread.reminder?.due === true
              ? small(h, "Done", PanelMessage.FinishedReminder({ threadId: thread.id }))
              : null,
      )
  );
};

const brokenRow = (h: H, projectId: string, record: MergeRecord, now: number) =>
  h.div
    .key(`broken-${record.id}`)
    .class("rail-thread")
    .children(
      h.span.class("rail-thread-glyph danger").children(icon(h, "failed", 15, 2)),
      h.div.class("rail-thread-text").children(
        h.div
          .class("rail-thread-head")
          .children(
            threadLink(h, projectId, record.threadId, record.title),
            h.span.class("rail-thread-meta").children(ago(record.at, now)),
          ),
        h.span
          .class("rail-thread-change")
          .attr("title", record.problem ?? "")
          .children(`${record.repository} failed after this merged. The queue waits.`),
        h.div
          .class("rail-thread-answers")
          .children(
            small(h, "Revert", PanelMessage.Answered({ recordId: record.id, answer: "revert" })),
            small(
              h,
              "Go on without a revert",
              PanelMessage.Answered({ recordId: record.id, answer: "dismiss" }),
            ),
          ),
      ),
    );

const AFTER: Record<MergeRecord["after"], string | null> = {
  pending: "checks run",
  passed: "checks passed",
  failed: "checks failed",
  unknown: null,
};

const recordRow = (h: H, projectId: string, record: MergeRecord, now: number) => {
  const after = AFTER[record.after];

  return h.div
    .key(record.id)
    .class("rail-thread")
    .children(
      h.span.class("rail-thread-glyph").children(icon(h, "check", 15, 2)),
      h.div
        .class("rail-thread-text")
        .children(
          h.div
            .class("rail-thread-head")
            .children(
              threadLink(h, projectId, record.threadId, record.title),
              h.span.class("rail-thread-meta").children(ago(record.at, now)),
            ),
          h.span
            .class("rail-thread-change")
            .children(`${allowedLabel(record.allowed)}${after === null ? "" : `, ${after}`}`),
        ),
    );
};

const newestFirst = (a: ThreadSummary, b: ThreadSummary) =>
  Number(b.starred === true) - Number(a.starred === true) || b.updatedAt - a.updatedAt;

const searchRow = (h: H, query: string, filter: Filter, menuOpen: boolean) =>
  h.div.class("rail-search").children(
    h.label.class("rail-search-box").children(
      icon(h, "search", 15),
      h.input
        .class("rail-search-input")
        .attr("type", "search")
        .attr("placeholder", "Search threads")
        .attr("aria-label", "Search threads")
        .value(query)
        .on("input", ({ value }) => PanelMessage.ChangedQuery({ query: value })),
    ),
    h.div.class("thread-menu-anchor").children(
      h.button
        .class("icon-button", filter !== "open" && "rail-filter-on")
        .attr("type", "button")
        .attr("aria-label", `Filter threads: ${filterLabel[filter]}`)
        .attr("title", "Filter")
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", menuOpen ? "true" : "false")
        .on("click", PanelMessage.ToggledFilter())
        .children(icon(h, "filter", 16)),
      menuOpen
        ? h.button
            .class("menu-scrim")
            .attr("type", "button")
            .attr("aria-label", "Close menu")
            .attr("tabindex", "-1")
            .on("click", PanelMessage.ToggledFilter())
        : null,
      menuOpen
        ? h.div
            .class("msg-menu thread-menu")
            .attr("role", "menu")
            .children(
              Filter.literals.map((item) =>
                h.button
                  .key(item)
                  .class("msg-menu-item")
                  .attr("type", "button")
                  .attr("role", "menuitemradio")
                  .attr("aria-checked", filter === item ? "true" : "false")
                  .on("click", PanelMessage.PickedFilter({ filter: item }))
                  .children(
                    filterLabel[item],
                    h.span.class("spacer"),
                    filter === item ? icon(h, "check", 14, 2) : null,
                  ),
              ),
            )
        : null,
    ),
  );

const fold = (h: H, label: string, open: boolean, message: Msg) =>
  h.button
    .class("rail-group-label rail-group-fold")
    .attr("type", "button")
    .attr("aria-expanded", open ? "true" : "false")
    .on("click", message)
    .children(label, icon(h, open ? "chevronDown" : "chevronRight", 13));

export const ThreadsPanel = Html.component({
  name: "ThreadsPanel",
  props: Schema.Struct({ projectId: Schema.String, now: Schema.Number }),
  model: Schema.Struct({
    query: Schema.String,
    filter: Filter,
    menu: Schema.Boolean,
    /** Null until the person folds or opens it: open when nothing else is there. */
    idle: Schema.NullOr(Schema.Boolean),
    aside: Schema.NullOr(Schema.Boolean),
    records: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The thread of the context menu. It stays while the menu goes away. */
    context: Schema.NullOr(
      Schema.Struct({
        threadId: Schema.String,
        open: Schema.Boolean,
        confirm: Schema.Boolean,
        side: Side,
      }),
    ),
    renaming: Schema.NullOr(Schema.Struct({ threadId: Schema.String, name: Schema.String })),
    sharing: Schema.NullOr(Schema.Struct({ threadId: Schema.String, copied: Schema.Boolean })),
  }),
  message: PanelMessage,
  events: PanelEvents,
  queries: {
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    merges: {
      query: GetMerges,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    artifacts: {
      query: ListArtifacts,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    checks: {
      query: ListChecks,
      args: ({ props, queries }) => {
        const commits = AsyncResult.getOrElse(
          queries.threads,
          (): ReadonlyArray<ThreadSummary> => [],
        ).flatMap(storedCommits);

        return commits.length === 0
          ? undefined
          : { projectId: ProjectId.make(props.projectId), commits };
      },
    },
    // What the review agents found, for the changes that the panel could call ready.
    reviews: {
      query: ListReviews,
      args: ({ props, queries }) =>
        AsyncResult.getOrElse(queries.threads, (): ReadonlyArray<ThreadSummary> => []).some(
          (thread) => thread.state === "ReadyForReview" && hasOpenChange(thread),
        )
          ? { projectId: ProjectId.make(props.projectId), threadId: null }
          : undefined,
    },
    shareLink: {
      query: GetThreadShare,
      args: ({ model }) =>
        model.sharing === null ? undefined : { threadId: ThreadId.make(model.sharing.threadId) },
    },
  },
})
  .make({
    init: () => ({
      query: "",
      filter: "open" as const,
      menu: false,
      idle: null,
      aside: null,
      records: false,
      error: null,
      context: null,
      renaming: null,
      sharing: null,
    }),
    update: {
      ChangedQuery: ($, { query }) => $.evolve({ query }),
      ToggledFilter: ($) => $.evolve({ menu: (open) => !open }),
      PickedFilter: ($, { filter }) => $.evolve({ filter, menu: false }),
      ToggledFold: ($, { group, open }) => $.evolve({ [group]: open }),
      ToggledRecords: ($) => $.evolve({ records: (open) => !open }),
      ClickedThread: ($, { threadId }) =>
        $.emit(PanelEvents.Opened({ threadId: ThreadId.make(threadId) })),
      ClickedPage: ($, { artifactId, version }) =>
        $.emit(PanelEvents.OpenedPage({ artifactId, version })),
      Queued: ($, { on, threadId }) =>
        $.run(QueueMerge.make({ threadId: ThreadId.make(threadId), on }).pipe(saved)),
      Answered: ($, { answer, recordId }) =>
        $.run(
          AnswerBrokenMerge.make({
            projectId: ProjectId.make($.props.projectId),
            recordId,
            answer,
          }).pipe(saved),
        ),
      EndedGrant: ($) =>
        $.run(
          GrantMerges.make({
            projectId: ProjectId.make($.props.projectId),
            until: null,
            allPaths: false,
          }).pipe(saved),
        ),
      Saved: ($, { error }) => $.evolve({ error }),
      OpenedMenu: ($, { threadId }) =>
        $.evolve({ context: { threadId, open: true, confirm: false, side: null }, error: null }),
      ClosedMenu: ($) =>
        $.evolve({ context: (context) => context && { ...context, open: false, side: null } }),
      ToggledSide: ($, { side }) =>
        $.evolve({ context: (context) => context && { ...context, side } }),
      Picked: ($, { value }) => {
        const { context } = $.model;

        const thread = AsyncResult.getOrElse(
          $.queries.threads,
          (): ReadonlyArray<ThreadSummary> => [],
        ).find((item) => item.id === context?.threadId);

        if (context === null || thread === undefined) return $.model;

        if (value === "delete") return $.evolve({ context: { ...context, confirm: true } });

        const threadId = thread.id;
        const href = AppRoute.Thread.href({ params: { projectId: $.props.projectId, threadId } });
        const closed = { context: { ...context, open: false, side: null } };
        const time = reminderTimes(Date.now()).find((item) => item.value === value);

        if (time !== undefined || value === "remind-none")
          return $.evolve(closed).run(
            RemindThread.make({ threadId, at: time?.at ?? null }).pipe(
              savedOr("Could not save the reminder."),
            ),
          );

        switch (value) {
          case "open":
            return $.evolve(closed).run(OpenWindow.make({ href }).pipe(Command.asNoop));
          case "link":
            return $.evolve(closed).run(
              CopyLink.make({ url: `${globalThis.location.origin}${href}` }).pipe(Command.asNoop),
            );
          case "public":
            return $.evolve({ ...closed, sharing: { threadId, copied: false } });
          case "attachments":
            return $.evolve(closed).run(
              HideAttachments.make({ threadId, hidden: thread.attachmentsHidden !== true }).pipe(
                savedOr("Could not change the thread."),
              ),
            );
          case "rename":
            return $.evolve({ ...closed, renaming: { threadId, name: thread.title } });
          case "pin":
            return $.evolve(closed).run(
              StarThread.make({ threadId, starred: thread.starred !== true }).pipe(
                savedOr("Could not save the pin."),
              ),
            );
          case "resolve":
            return $.evolve(closed).run(
              ResolveThread.make({ threadId, resolved: thread.state !== "Resolved" }).pipe(
                savedOr("Could not change the thread."),
              ),
            );
          case "delete-now":
            return $.evolve(closed).run(
              DeleteThread.make({ threadId }).pipe(
                Command.match({
                  onSuccess: () => PanelMessage.Deleted({ threadId }),
                  onFailure: () => PanelMessage.Saved({ error: "Could not delete the thread." }),
                }),
              ),
            );
          default:
            return $.model;
        }
      },
      ChangedName: ($, { name }) =>
        $.evolve({ renaming: (renaming) => renaming && { ...renaming, name } }),
      SubmittedName: ($) => {
        const { renaming } = $.model;
        const title = renaming?.name.trim() ?? "";

        return renaming === null || title === ""
          ? $.evolve({ renaming: null })
          : $.evolve({ renaming: null }).run(
              RenameThread.make({ threadId: ThreadId.make(renaming.threadId), title }).pipe(
                savedOr("Could not rename the thread."),
              ),
            );
      },
      CancelledName: ($) => $.evolve({ renaming: null }),
      FinishedReminder: ($, { threadId }) =>
        $.run(
          RemindThread.make({ threadId: ThreadId.make(threadId), at: null }).pipe(
            savedOr("Could not save the reminder."),
          ),
        ),
      Deleted: ($, { threadId }) =>
        $.evolve({ context: null })
          .run(ForgetMessages.make({ threadId }).pipe(Command.asNoop))
          .emit(PanelEvents.Deleted({ threadId })),
      ClosedShare: ($) => $.evolve({ sharing: null }),
      ClickedMakeLink: ($) =>
        $.model.sharing === null
          ? $.model
          : $.run(
              ShareThread.make({ threadId: ThreadId.make($.model.sharing.threadId) }).pipe(
                savedOr("Could not make the link."),
              ),
            ),
      ClickedUnshare: ($) =>
        $.model.sharing === null
          ? $.model
          : $.run(
              UnshareThread.make({ threadId: ThreadId.make($.model.sharing.threadId) }).pipe(
                savedOr("Could not turn off the link."),
              ),
            ),
      ClickedCopyLink: ($, { url }) =>
        $.evolve({ sharing: (sharing) => sharing && { ...sharing, copied: true } }).run(
          CopyLink.make({ url }).pipe(Command.asNoop),
        ),
    },
    subscriptions: ({ model }) => [
      // The menu takes letters to find a row by its name. These come first.
      model.context?.open === true &&
        !model.context.confirm &&
        model.context.side === null &&
        HtmlSubscription.onDocument(
          "keydown",
          ({ alt, composing, ctrl, key, meta }) => {
            const value = alt || composing || ctrl || meta ? undefined : threadMenuKey(key);

            return value === undefined ? undefined : PanelMessage.Picked({ value });
          },
          { capture: true, preventDefault: true },
        ),
    ],
    view: (h, model) => {
      const { now, projectId } = h.props;

      const threads = AsyncResult.getOrElse(
        h.queries.threads,
        (): ReadonlyArray<ThreadSummary> => [],
      ).filter((thread) => thread.kind === "worker");

      const merges = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);

      const shown: Shown = {
        projectId,
        merges,
        checks: AsyncResult.getOrElse(h.queries.checks, () => []),
        reviews: AsyncResult.getOrElse(h.queries.reviews, () => []),
        artifacts: AsyncResult.getOrElse(h.queries.artifacts, () => []),
        now,
        menuFor: model.context?.open === true ? model.context.threadId : null,
        renaming: model.renaming,
      };

      const picked = threads.find((thread) => thread.id === model.context?.threadId);

      const state: ThreadMenuState | null =
        model.context === null || picked === undefined
          ? null
          : {
              thread: picked,
              attached: Object.values(attachedTo(picked, shown)).some((item) => item != null),
              confirm: model.context.confirm,
              side: model.context.side,
              now,
            };

      const words = model.query.trim().toLowerCase();
      const sorted = threads.toSorted(newestFirst);

      const rows = (list: ReadonlyArray<ThreadSummary>, menu: ContextMenuParts) =>
        list.map((thread) => threadRow(h, thread, shown, menu));

      const none = (text: string) => h.p.class("rail-none").children(text);

      const flat = (list: ReadonlyArray<ThreadSummary>, empty: string, menu: ContextMenuParts) =>
        list.length === 0 ? none(empty) : h.div.class("rail-list").children(rows(list, menu));

      const groups = (menu: ContextMenuParts) => {
        const inGroup = Map.groupBy(
          sorted.filter((thread) => thread.state !== "Resolved"),
          (thread) => groupOf(thread, merges.queue),
        );

        const broken = brokenOf(merges);

        const names =
          model.filter === "waiting" ? (["waiting", "review", "unread"] as const) : GROUPS;

        const parts = names.flatMap((name): ReadonlyArray<View.Content<Msg, never>> => {
          const list = inGroup.get(name) ?? [];
          const extra = name === "waiting" ? broken : [];
          const total = list.length + extra.length;

          if (total === 0) return [];

          const folds = name === "idle" || name === "aside";
          const open = !folds || (model[name] ?? inGroup.size + broken.length === 1);
          const label = `${groupLabel[name]} · ${total}`;

          return [
            h.section
              .key(name)
              .class("rail-group")
              .children(
                folds
                  ? fold(h, label, open, PanelMessage.ToggledFold({ group: name, open: !open }))
                  : h.h2.class("rail-group-label").children(label),
                extra.map((record) => brokenRow(h, projectId, record, now)),
                open ? rows(list, menu) : null,
              ),
          ];
        });

        const { records } = merges;

        if (parts.length === 0 && (records.length === 0 || model.filter === "waiting"))
          return none(
            model.filter === "waiting"
              ? "Nothing needs you."
              : threads.length > 0
                ? "No open threads."
                : AsyncResult.isInitial(h.queries.threads)
                  ? "Loading"
                  : "No threads yet. Ask for some work and it shows up here.",
          );

        return h.div.class("rail-list").children(
          parts,
          records.length === 0 || model.filter === "waiting"
            ? null
            : h.section
                .key("records")
                .class("rail-group")
                .children(
                  fold(
                    h,
                    `Merged lately · ${records.length}`,
                    model.records,
                    PanelMessage.ToggledRecords(),
                  ),
                  model.records
                    ? records.map((record) => recordRow(h, projectId, record, now))
                    : null,
                ),
        );
      };

      return h.div.class("threads-panel").children(
        searchRow(h, model.query, model.filter, model.menu),
        merges.grant === null
          ? null
          : h.div
              .class("merge-strip")
              .children(
                icon(h, "clock", 15),
                h.span.class("merge-grant-text").children(grantText(merges.grant, now)),
                small(h, "End now", PanelMessage.EndedGrant()),
              ),
        model.error === null
          ? null
          : h.p.class("save-notice bad").attr("role", "alert").children(model.error),
        ContextMenu(h, {
          key: "thread-menu",
          props: {
            open: state !== null && model.context?.open === true,
            items: state === null ? [] : threadMenuItems(state),
          },
          onEmit: {
            RequestedOpen: ({ triggerId }) =>
              triggerId?.startsWith(ROW_ID) === true
                ? PanelMessage.OpenedMenu({ threadId: triggerId.slice(ROW_ID.length) })
                : undefined,
            RequestedClose: () => PanelMessage.ClosedMenu(),
            Picked: ({ value }) => PanelMessage.Picked({ value }),
            Highlighted: () => undefined,
            Settled: () => undefined,
          },
          view: (menu) =>
            h.div.class("rail-threads-body").children(
              words !== ""
                ? flat(
                    sorted.filter((thread) => thread.title.toLowerCase().includes(words)),
                    "No thread has that in its title.",
                    menu,
                  )
                : model.filter === "resolved"
                  ? flat(
                      sorted.filter((thread) => thread.state === "Resolved"),
                      "No resolved threads.",
                      menu,
                    )
                  : groups(menu),
              state === null
                ? null
                : threadMenuPanel(h, menu, state, {
                    picked: (value) => PanelMessage.Picked({ value }),
                    side: (side) => PanelMessage.ToggledSide({ side }),
                  }),
            ),
        }),
        model.sharing === null
          ? null
          : shareSheet(
              h,
              {
                title: "Public link",
                share: AsyncResult.getOrElse(h.queries.shareLink, () => null),
                loading: AsyncResult.isInitial(h.queries.shareLink),
                copied: model.sharing.copied,
              },
              {
                close: PanelMessage.ClosedShare(),
                make: PanelMessage.ClickedMakeLink(),
                unshare: PanelMessage.ClickedUnshare(),
                copy: (url) => PanelMessage.ClickedCopyLink({ url }),
              },
              null,
            ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListThreads.layer,
      GetMerges.layer,
      ListArtifacts.layer,
      ListChecks.layer,
      ListReviews.layer,
      QueueMerge.layer,
      AnswerBrokenMerge.layer,
      GrantMerges.layer,
      GetThreadShare.layer,
      ShareThread.layer,
      UnshareThread.layer,
      ResolveThread.layer,
      RenameThread.layer,
      StarThread.layer,
      RemindThread.layer,
      HideAttachments.layer,
      DeleteThread.layer,
    ]),
  );
