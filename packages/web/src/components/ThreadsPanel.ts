import type { ArtifactSummary } from "@farstep/contract/Artifact";
import type { CheckSummary } from "@farstep/contract/Checks";
import { isStillChecked, openChangeOf, storedCommits } from "@farstep/contract/ChangeStatus";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { isForReview, isUnread } from "@farstep/contract/Inbox";
import { hasOpenChange } from "@farstep/contract/Issue";
import {
  EMPTY_MERGES,
  isBroken,
  type MergeRecord,
  type Merges,
  withMerged,
} from "@farstep/contract/Merge";
import type { Review } from "@farstep/contract/ReviewAgent";
import {
  changeKey,
  changesOf,
  earlierOf,
  isAside,
  snippetOf,
  type ThreadChange,
  type ThreadSummary,
  stepOf,
  stepTime,
} from "@farstep/contract/Thread";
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
  HideAttachments,
  ListArtifacts,
  ListChecks,
  ListReviews,
  ListThreads,
  QueueMerge,
  ReadThread,
  RemindThread,
  RenameThread,
  ResolveThread,
  ShareThread,
  StarThread,
  UnshareThread,
} from "../client/Rpc.ts";
import { ForgetMessages } from "../client/Transcripts.ts";
import { AppRoute } from "../routes.ts";
import { icon, stateGlyph } from "../ui/Icons.ts";
import { shareSheet } from "../ui/ShareSheet.ts";
import {
  OpenWindow,
  reminderText,
  reminderTimes,
  threadMenuItems,
  threadMenuKey,
  threadMenuPanel,
  type ThreadMenuState,
} from "../ui/ThreadMenu.ts";
import { ago, prNumber, stateLabel, unreadDot } from "../ui/View.ts";
import { FocusField } from "./Focus.ts";
import { mergeFailure } from "./Merging.ts";
import { LayerFocus } from "./LayerFocus.ts";

/**
 * The threads of a project by their state, first those that wait on the person. Each thread is there
 * once, also one with several pull requests, and its icon is the one of its group. The merge queue has no list of its own: what it does with a change
 * stands on the row of the thread that made it, and the merges are in the thread.
 */

const Filter = Schema.Literals(["open", "waiting", "resolved"]);

type Filter = typeof Filter.Type;

const filterLabel: Record<Filter, string> = {
  open: "All",
  waiting: "Needs you",
  resolved: "Resolved",
};

const Group = Schema.Literals(["waiting", "working", "idle", "resolved"]);

type Group = typeof Group.Type;

const Side = Schema.NullOr(Schema.Literals(["share", "remind"]));

const PanelMessage = UiSchema.TaggedEnum({
  ChangedQuery: { query: Schema.String },
  ToggledFilter: {},
  PickedFilter: { filter: Filter },
  ToggledFold: { group: Group, open: Schema.Boolean },
  ClickedPage: { artifactId: Schema.String, version: Schema.Number },
  Queued: { threadId: Schema.String, on: Schema.Boolean },
  Answered: { recordId: Schema.String, answer: Schema.Literals(["revert", "dismiss"]) },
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
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
  Deleted: { threadId: Schema.String },
});

type Msg = typeof PanelMessage.Type;

type H = Html.H<Msg>;

/** Each group, by the state that gives it its name and its icon. */
const groupState = {
  waiting: "WaitingOnYou",
  working: "Working",
  idle: "Idle",
  resolved: "Resolved",
} as const satisfies Record<Group, ThreadSummary["state"]>;

/** What says how far the changes of the threads are. */
interface Progress {
  readonly merges: Merges;
  readonly checks: ReadonlyArray<CheckSummary>;
  readonly reviews: ReadonlyArray<Review>;
  readonly now: number;
}

const openOf = (thread: ThreadSummary, { checks, now, reviews }: Progress) =>
  hasOpenChange(thread) ? openChangeOf(thread, checks, reviews, now) : null;

const groupOf = (thread: ThreadSummary, progress: Progress): Group => {
  const { queue } = progress.merges;

  if (thread.state === "Resolved") return "resolved";

  // Set aside by the person: it asks for nothing until its reminder is due.
  if (!isAside(thread)) {
    if (thread.state === "WaitingOnYou") return "waiting";

    if (isForReview(thread, queue))
      return isStillChecked(thread, openOf(thread, progress), progress.now) &&
        thread.reminder?.due !== true
        ? "working"
        : "waiting";

    if (thread.reminder?.due === true) return "waiting";
  }

  return thread.state === "Working" ||
    thread.state === "Landing" ||
    queue.some((item) => item.threadId === thread.id)
    ? "working"
    : "idle";
};

/** Merges that broke the default branch, and no thread reverts them yet. */
const brokenOf = (merges: Merges) =>
  merges.records.filter((record) => isBroken(record) && record.revertThreadId === null);

/** The person has something to do or to read there. */
const isTheirs = (thread: ThreadSummary, progress: Progress) =>
  groupOf(thread, progress) === "waiting" || isUnread(thread);

/**
 * How many things in this project need the person or are there to read. A thread that is both
 * counts once.
 */
export const forPerson = (threads: ReadonlyArray<ThreadSummary>, progress: Progress) =>
  withMerged(threads, progress.merges.records).filter(
    (thread) => thread.kind === "worker" && isTheirs(thread, progress),
  ).length + brokenOf(progress.merges).length;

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

const ROW_ID = "thread-row-";

const threadLink = (h: H, projectId: string, threadId: string, title: string) =>
  h.a
    .class("rail-thread-title")
    .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
    .attr("title", title)
    .children(title);

const small = (h: H, label: string, message: Msg) =>
  h.button
    .key(label)
    .class("button rail-thread-button")
    .attr("type", "button")
    .on("click", message)
    .children(label);

interface Shown extends Progress {
  readonly projectId: string;
  readonly artifacts: ReadonlyArray<ArtifactSummary>;
  /** The thread whose menu is open. */
  readonly menuFor: string | null;
  readonly renaming: { readonly threadId: string; readonly name: string } | null;
}

/** What the thread needs from the person, does now, or said last. */
const lineOf = (thread: ThreadSummary, { held, queue }: Merges) => {
  if (thread.state === "WaitingOnYou") return thread.ask?.text ?? thread.waitingReason;

  if (thread.reminder?.due === true) return "You asked to be reminded.";

  const now =
    queue.find((item) => item.threadId === thread.id)?.note ??
    held.find((item) => item.threadId === thread.id)?.reason ??
    stepOf(thread)?.title ??
    thread.doing;

  if (now !== undefined) return now;

  // The last report is old news while the agent works again.
  if (thread.state === "Working") return null;

  return thread.report === null ? null : snippetOf(thread.report.summary);
};

/** The changes of a thread that are open or merged, the oldest first. */
const pullsOf = (thread: ThreadSummary) => {
  const all = [...earlierOf(thread), ...changesOf(thread)];

  return {
    open: all.filter((change) => change.state === "open" && thread.state !== "Resolved"),
    merged: all.filter((change) => change.state === "merged"),
  };
};

/** The changes and the newest page of a thread, for its row. */
const attachedTo = (thread: ThreadSummary, shown: Shown) => {
  const { merged, open } = pullsOf(thread);

  return {
    pulls: open.length + merged.length === 0 ? null : { merged, open },
    page: shown.artifacts
      .filter((item) => item.threadId === thread.id)
      .toSorted((a, b) => b.updatedAt - a.updatedAt)[0],
  };
};

/** More changes than this of one kind are a count. */
const NAMED = 2;

const pullLink = (h: H, change: ThreadChange) => {
  const merged = change.state === "merged";
  const glyph = icon(h, merged ? "merge" : "pullRequest", 14, 2);
  const look = merged ? "change-pull change-merged" : "change-pull";
  const title = `${change.repository} · ${merged ? "Merged" : "Open"}`;

  return change.url === null
    ? h.span
        .key(changeKey(change) || change.branch)
        .class(look)
        .attr("title", title)
        .children(glyph, change.number === undefined ? "Change request" : `#${change.number}`)
    : h.a
        .key(change.url)
        .class(look)
        .attr("href", change.url)
        .attr("target", "_blank")
        .attr("rel", "noreferrer")
        .attr("title", title)
        .children(glyph, `#${prNumber(change.url)}`);
};

const pullLinks = (h: H, changes: ReadonlyArray<ThreadChange>, word: "open" | "merged") =>
  changes.length <= NAMED
    ? changes.map((change) => pullLink(h, change))
    : h.span
        .key(word)
        .class("change-pull", word === "merged" && "change-merged")
        .children(
          icon(h, word === "merged" ? "merge" : "pullRequest", 14, 2),
          `${changes.length} ${word}`,
        );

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
  const group = groupOf(thread, shown);
  const signIn = group === "waiting" && thread.reauthUrl !== null;
  const glyph = stateGlyph(h, groupState[group], signIn);
  const draft = readDraft(thread.id).trim() !== "";
  const queued = merges.queue.find((item) => item.threadId === thread.id);
  const line = lineOf(thread, merges);
  const step = stepOf(thread);
  // The line can say something else, such as what the merge queue does.
  const time = step !== null && step.title === line ? stepTime(step, now) : "";
  const { page, pulls } = attachedTo(thread, shown);
  const change = openOf(thread, shown);

  // The person said yes already: "Ready to merge" would ask for it once more.
  const status =
    change === null || change.status === "" || (queued !== undefined && change.ready)
      ? null
      : h.span.key("status").class("change-status", change.tone).children(change.status);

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

  const branch =
    thread.attachmentsHidden === true || (pulls === null && chip === null)
      ? null
      : h.div
          .class("rail-thread-branch")
          .children(
            pulls === null ? null : pullLinks(h, pulls.open, "open"),
            pulls === null ? null : pullLinks(h, pulls.merged, "merged"),
            status,
            chip,
          );

  if (renaming?.threadId === thread.id)
    return h.div
      .key(`rename-${thread.id}`)
      .class("rail-thread")
      .children(h.span.class("rail-thread-glyph").children(glyph), renameField(h, renaming.name));

  return (
    menu
      .trigger(h.div.attr("id", `${ROW_ID}${thread.id}`))
      .key(thread.id)
      .class(
        "rail-thread",
        menuFor === thread.id && "rail-thread-on",
        isUnread(thread) && "rail-thread-unread",
      )
      // The link inside takes the focus.
      .attr("tabindex", "-1")
      .children(
        h.span
          .class("rail-thread-glyph")
          .attr("title", stateLabel[groupState[group]])
          .children(glyph),
        h.div.class("rail-thread-text").children(
          h.div.class("rail-thread-head").children(
            threadLink(h, projectId, thread.id, thread.title),
            // Before the age, so that the ages of all rows line up.
            isUnread(thread) ? unreadDot(h) : null,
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
          h.div.class("rail-thread-below").children(
            h.div.class("rail-thread-lines").children(
              line === null
                ? null
                : h.span
                    .class("rail-thread-change")
                    .attr("title", time === "" ? line : `${line} · ${time}`)
                    .children(
                      h.span.class("rail-thread-step").children(line),
                      time === "" ? null : h.span.class("rail-thread-time").children(`· ${time}`),
                    ),
              branch,
            ),
            queued !== undefined
              ? small(h, "Take out", PanelMessage.Queued({ threadId: thread.id, on: false }))
              : change?.ready === true && group === "waiting"
                ? small(h, "Merge", PanelMessage.Queued({ threadId: thread.id, on: true }))
                : thread.reminder?.due === true
                  ? small(h, "Done", PanelMessage.FinishedReminder({ threadId: thread.id }))
                  : null,
          ),
        ),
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
          .class("rail-thread-failed")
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
            .onMount(LayerFocus())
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

/** `dot`: what is under a closed group that the person has to do or to read. */
const fold = (h: H, label: string, open: boolean, dot: "action" | "unread" | null, message: Msg) =>
  h.button
    .class("rail-group-label rail-group-fold")
    .attr("type", "button")
    .attr("aria-expanded", open ? "true" : "false")
    .on("click", message)
    .children(
      label,
      icon(h, open ? "chevronDown" : "chevronRight", 13),
      open || dot === null
        ? null
        : dot === "unread"
          ? unreadDot(h)
          : h.span.class("unread-dot action").attr("role", "img").attr("aria-label", "Needs you"),
    );

export const ThreadsPanel = Html.component({
  name: "ThreadsPanel",
  props: Schema.Struct({ projectId: Schema.String, now: Schema.Number }),
  model: Schema.Struct({
    query: Schema.String,
    filter: Filter,
    menu: Schema.Boolean,
    /** The groups that the person folded or opened. */
    folds: Schema.Array(Schema.Struct({ group: Group, open: Schema.Boolean })),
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
      folds: [],
      error: null,
      context: null,
      renaming: null,
      sharing: null,
    }),
    update: {
      ChangedQuery: ($, { query }) => $.evolve({ query }),
      ToggledFilter: ($) => $.evolve({ menu: (open) => !open }),
      PickedFilter: ($, { filter }) => $.evolve({ filter, menu: false }),
      ToggledFold: ($, { group, open }) =>
        $.evolve({
          folds: (folds) => [...folds.filter((one) => one.group !== group), { group, open }],
        }),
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
          case "read":
            return $.evolve(closed).run(
              ReadThread.make({ threadId, read: thread.unread ?? Date.now() }).pipe(
                savedOr("Could not mark the thread as read."),
              ),
            );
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

      const merges = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);

      const threads = withMerged(
        AsyncResult.getOrElse(h.queries.threads, (): ReadonlyArray<ThreadSummary> => []),
        merges.records,
      ).filter((thread) => thread.kind === "worker");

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

      const theirs = model.filter === "waiting";

      const groups = (menu: ContextMenuParts) => {
        const inGroup = Map.groupBy(
          theirs ? sorted.filter((thread) => isTheirs(thread, shown)) : sorted,
          (thread) => groupOf(thread, shown),
        );

        const broken = brokenOf(merges);

        const parts = Group.literals.flatMap((name): ReadonlyArray<View.Content<Msg, never>> => {
          const list = inGroup.get(name) ?? [];
          const extra = name === "waiting" ? broken : [];
          const total = list.length + extra.length;

          if (total === 0) return [];

          // What is over is closed at first, but not when the person looks for what is theirs.
          const open =
            model.folds.find((one) => one.group === name)?.open ?? (theirs || name !== "resolved");

          const label = `${stateLabel[groupState[name]]} · ${total}`;

          const dot = name === "waiting" ? "action" : list.some(isUnread) ? "unread" : null;

          return [
            h.section
              .key(name)
              .class("rail-group")
              .children(
                fold(h, label, open, dot, PanelMessage.ToggledFold({ group: name, open: !open })),
                open ? extra.map((record) => brokenRow(h, projectId, record, now)) : null,
                open ? rows(list, menu) : null,
              ),
          ];
        });

        return parts.length === 0
          ? none(
              theirs
                ? "Nothing needs you."
                : AsyncResult.isInitial(h.queries.threads)
                  ? "Loading"
                  : "No threads yet. Ask for some work and it shows up here.",
            )
          : h.div.class("rail-list").children(parts);
      };

      return h.div.class("threads-panel").children(
        searchRow(h, model.query, model.filter, model.menu),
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
      GetThreadShare.layer,
      ShareThread.layer,
      UnshareThread.layer,
      ResolveThread.layer,
      RenameThread.layer,
      StarThread.layer,
      ReadThread.layer,
      RemindThread.layer,
      HideAttachments.layer,
      DeleteThread.layer,
    ]),
  );
