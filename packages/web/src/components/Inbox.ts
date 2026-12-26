import type { AskChoice } from "@farstep/contract/Ask";
import { GENERAL_SCOPE } from "@farstep/contract/Customization";
import { Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Inbox, InboxGroup, InboxItem, InboxPast, InboxUnread } from "@farstep/contract/Inbox";
import { hueOf, iconOf, type Project } from "@farstep/contract/Project";
import type { ThreadAsk } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ContextMenu, type ContextMenuParts } from "effect/ui/kit";
import {
  AnswerApproval,
  AnswerBrokenMerge,
  AnswerMcpInput,
  DecideAgentEdit,
  GetInbox,
  ListInboxHistory,
  ListProjects,
  QueueMerge,
  ReadAllThreads,
  ReadThread,
  RemindThread,
  ResumeThread,
  SetInboxLater,
} from "../client/Rpc.ts";
import { AppRoute, CHANGES_HASH } from "../routes.ts";
import { factRows } from "../ui/AskCard.ts";
import { icon } from "../ui/Icons.ts";
import { changeLine } from "../ui/ChangeLine.ts";
import { segments } from "../ui/Settings.ts";
import { OpenWindow } from "../ui/ThreadMenu.ts";
import { ago, unreadDot } from "../ui/View.ts";

/** What needs the person, of all projects. An item goes away when nothing waits for them any more. */

/** The id and version of an item that the person answered a moment ago. */
const Item = { id: Schema.String, version: Schema.String };

const InboxMessage = UiSchema.TaggedEnum({
  Opened: { projectId: Schema.String, threadId: Schema.String, changes: Schema.Boolean },
  Answered: { ...Item, threadId: Schema.String, inputId: Schema.String, answer: Schema.String },
  Decided: {
    ...Item,
    threadId: Schema.String,
    approvalId: Schema.String,
    decision: Schema.Literals(["once", "deny"]),
  },
  ClickedMerge: { ...Item, threadId: Schema.String },
  Reverted: {
    ...Item,
    projectId: Schema.String,
    recordId: Schema.String,
    answer: Schema.Literals(["revert", "dismiss"]),
  },
  DecidedEdit: {
    ...Item,
    projectId: Schema.String,
    editId: Schema.String,
    action: Schema.Literals(["apply", "dismiss"]),
  },
  TriedAgain: { ...Item, threadId: Schema.String },
  FinishedReminder: { ...Item, threadId: Schema.String },
  MarkedRead: { ...Item, threadId: Schema.String, at: Schema.Number },
  MarkedAllRead: { listed: Schema.Array(Schema.Struct(Item)) },
  OpenedMenu: { id: Schema.String },
  ClosedMenu: {},
  ClickedWindow: { projectId: Schema.String, threadId: Schema.String },
  ClickedLater: { ...Item, later: Schema.Boolean },
  Dismissed: Item,
  PickedTab: { tab: Schema.Literals(["open", "history"]) },
  ToggledSuggested: {},
  ToggledLater: {},
  Saved: {},
  Failed: { id: Schema.String, error: Schema.String },
});

const InboxEvents = UiSchema.TaggedEnum({
  /** Show this thread beside the list. */
  Beside: { projectId: Schema.String, threadId: Schema.String, changes: Schema.Boolean },
});

type Msg = typeof InboxMessage.Type;

type H = Html.H<Msg>;

/** What `error` and `answered` know "Mark all as read" by. */
const ALL_READ = "unread:";

const Answer = Schema.Struct({ ...Item, at: Schema.Number });

/** An answer takes a moment to reach the thread. Until then the item must not come back. */
const ANSWER_MS = 30_000;

const failure = (error: Error, words: string) => (error instanceof Invalid ? error.message : words);

const settled = (id: string, words = "Could not send the answer. Try again.") =>
  Command.match({
    onSuccess: () => InboxMessage.Saved(),
    onFailure: (error: Error) => InboxMessage.Failed({ id, error: failure(error, words) }),
  });

const button = (h: H, label: string, message: Msg, says = "") =>
  h.button
    .key(label)
    .class("button button-small")
    .attr("type", "button")
    .attr("title", says === "" ? undefined : says)
    .on("click", message)
    .children(label);

const threadHref = (item: InboxItem, threadId: string) =>
  AppRoute.Thread.href({ params: { projectId: item.projectId, threadId } });

const hrefOf = (item: InboxItem) => {
  if (item.kind === "edit")
    return item.projectId === GENERAL_SCOPE
      ? AppRoute.PluginsTab.href({ params: { tab: "changes" } })
      : AppRoute.ProjectPluginsTab.href({ params: { projectId: item.projectId, tab: "changes" } });

  if (item.threadId !== null && item.kind !== "signin") return threadHref(item, item.threadId);

  return item.url ?? AppRoute.Projects.href();
};

/** Beside the list where there is room; else the link works as any other. */
const opensThread =
  (projectId: string, threadId: string, changes = false) =>
  (press: Html.PointerPayload) =>
    press.meta ||
    press.ctrl ||
    press.shift ||
    press.alt ||
    !globalThis.matchMedia("(min-width: 1100px) and (hover: hover)").matches
      ? undefined
      : InboxMessage.Opened({ projectId, threadId, changes });

const opens = (item: InboxItem, changes = false) =>
  item.threadId === null || item.kind === "signin" || item.kind === "edit"
    ? () => undefined
    : opensThread(item.projectId, item.threadId, changes);

/** The thread can be open beside the list already: then a press goes to its end, or to its diff. */
const openButton = (h: H, item: InboxItem, label: string, changes = false) =>
  h.a
    .key(changes ? "changes" : "open")
    .class("button button-small")
    .attr("href", changes ? `${hrefOf(item)}${CHANGES_HASH}` : hrefOf(item))
    .on("click", opens(item, changes), { preventDefault: true })
    .children(label);

/** The answers to a call from a server that did not write them. */
const PLAIN = { deny: { label: "Deny", says: "" }, once: { label: "Allow once", says: "" } };

/** What runs, word for word. The raw input of a call with a card is only in the thread. */
const detailOf = ({ card, detail }: ThreadAsk) => (card === undefined ? detail : card.code);

/** All that the person says yes to is here. Older servers also say so of a card that is not all. */
const isWhole = ({ card, whole }: ThreadAsk) => whole && card?.covered !== false;

/** What each choice of a question leads to. */
const choiceLines = (h: H, choices: ReadonlyArray<AskChoice>) =>
  choices.every(({ says }) => says === "")
    ? null
    : h.ul
        .class("inbox-choices")
        .children(
          ...choices.map(({ label, says }) =>
            h.li.key(label).children(h.span.children(label), says === "" ? null : ` ${says}`),
          ),
        );

const askBody = (h: H, ask: ThreadAsk) => {
  const detail = detailOf(ask);
  const { card, choices = [], reason } = ask;

  return [
    reason === null
      ? null
      : h.p
          .key("reason")
          .class("inbox-reason danger")
          .children(card === undefined ? reason : `Auto mode stopped this. ${reason}`),
    card === undefined ? null : factRows(h, card.facts),
    detail === null
      ? null
      : h.pre
          .key("detail")
          .class("inbox-detail")
          .children(isWhole(ask) ? detail : `${detail}…`),
    card === undefined || card.link === null
      ? null
      : h.a
          .key("link")
          .class("ask-link")
          .attr("href", card.link.url)
          .attr("target", "_blank")
          .attr("rel", "noreferrer")
          .children(card.link.label, icon(h, "external", 13)),
    choiceLines(h, choices),
  ];
};

const askActions = (h: H, item: InboxItem): ReadonlyArray<View.Content<Msg, never>> => {
  const { ask, id, threadId, version } = item;

  if (ask === null || threadId === null) return [];

  const decide = (decision: "once" | "deny") =>
    InboxMessage.Decided({ id, version, threadId, approvalId: ask.id, decision });

  const { deny, once } = ask.card ?? PLAIN;
  const no = button(h, deny.label, decide("deny"), deny.says);

  // A yes is only for what the person can read here. A no is safe at once.
  if (!isWhole(ask))
    return ask.kind === "approval"
      ? [no, openButton(h, item, item.opens ?? "See all of it")]
      : [openButton(h, item, item.opens ?? "Answer in the thread")];

  if (ask.kind === "question")
    return ask.options.map((answer) =>
      button(h, answer, InboxMessage.Answered({ id, version, threadId, inputId: ask.id, answer })),
    );

  return [no, button(h, once.label, decide("once"), once.says)];
};

/** What the person can do here. All other items open. */
const actionsOf = (h: H, item: InboxItem): ReadonlyArray<View.Content<Msg, never>> => {
  const { id, projectId, ref, threadId, version } = item;

  switch (item.kind) {
    case "ask":
      return askActions(h, item);
    case "signin":
      return [
        h.a
          .key("signin")
          .class("button button-small button-primary")
          .attr("href", hrefOf(item))
          .children("Sign in"),
      ];
    case "stopped":
      return [
        openButton(h, item, item.opens ?? "Reply in the thread"),
        ...(item.retry === true && threadId !== null
          ? [button(h, "Try again", InboxMessage.TriedAgain({ id, version, threadId }))]
          : []),
      ];
    case "change":
      return [
        openButton(h, item, item.opens ?? "See the changes", true),
        // Something is wrong with it, and the agent corrects it.
        ...(item.change?.tone === "danger" ? [openButton(h, item, "Reply in the thread")] : []),
        ...(item.change?.ready === true && threadId !== null
          ? [
              button(
                h,
                item.merges ?? "Merge",
                InboxMessage.ClickedMerge({ id, version, threadId }),
              ),
            ]
          : []),
      ];
    case "reminder":
      return [
        openButton(h, item, item.opens ?? "Open the thread"),
        ...(threadId === null
          ? []
          : [
              button(
                h,
                "Clear the reminder",
                InboxMessage.FinishedReminder({ id, version, threadId }),
              ),
            ]),
      ];
    case "broken": {
      if (ref === null) return [];

      const answer = (what: "dismiss" | "revert") =>
        InboxMessage.Reverted({ id, version, projectId, recordId: ref, answer: what });

      return [
        button(h, "Go on without a revert", answer("dismiss")),
        button(h, "Revert the merge", answer("revert")),
      ];
    }

    case "edit": {
      if (ref === null) return [];

      const decide = (action: "apply" | "dismiss") =>
        InboxMessage.DecidedEdit({ id, version, projectId, editId: ref, action });

      return [
        button(h, "Dismiss", decide("dismiss")),
        button(h, "Apply the change", decide("apply")),
      ];
    }
  }
};

const lead = (h: H, item: Pick<InboxItem, "kind"> | null, project: Project | undefined) => {
  if (item?.kind === "signin" || item?.kind === "broken")
    return h.span.class("inbox-lead danger").children(icon(h, "failed", 18, 2));

  return project === undefined || project.kind === "conversation"
    ? h.span.class("inbox-lead").children(icon(h, project === undefined ? "gear" : "threads", 18))
    : h.span
        .class("inbox-lead project-icon", `hue-${hueOf(project)}`)
        .children(icon(h, iconOf(project), 18));
};

/** What is over has no sign-in to go to: its thread is what is left. */
const pastHref = (item: InboxItem) =>
  item.threadId === null ? hrefOf(item) : threadHref(item, item.threadId);

/** An unread answer goes from the list at once too, when the person marks it. */
const unreadKey = ({ at, threadId }: { readonly at: number; readonly threadId: string }) => ({
  id: `${ALL_READ}${threadId}`,
  version: String(at),
});

/** The unread answer of an item, if it has one. An older deployment does not say when it came. */
const unreadOf = ({ threadId, unread, unreadAt }: InboxItem) =>
  unread === true && unreadAt !== undefined && threadId !== null
    ? { threadId, at: unreadAt }
    : null;

/** The menu of a row: a right click, the Menu key, or a long press opens it. */
interface MenuRow {
  readonly value: string;
  readonly label: string;
  readonly message: Msg;
}

const windowRow = (projectId: string, threadId: string): MenuRow => ({
  value: "window",
  label: "Open in new window",
  message: InboxMessage.ClickedWindow({ projectId, threadId }),
});

const readRow = (unread: { readonly at: number; readonly threadId: string }): MenuRow => ({
  value: "read",
  label: "Mark as read",
  message: InboxMessage.MarkedRead({ ...unreadKey(unread), ...unread }),
});

const itemMenu = (item: InboxItem): ReadonlyArray<MenuRow> => {
  const { id, projectId, threadId, version } = item;
  const unread = unreadOf(item);

  return [
    ...(threadId === null || item.kind === "signin" ? [] : [windowRow(projectId, threadId)]),
    ...(unread === null ? [] : [readRow(unread)]),
    {
      value: "later",
      label: item.later ? "Put back" : "Later",
      message: InboxMessage.ClickedLater({ id, version, later: !item.later }),
    },
    // As in `putAway`.
    ...(item.later || item.kind === "edit"
      ? []
      : [{ value: "dismiss", label: "Dismiss", message: InboxMessage.Dismissed({ id, version }) }]),
  ];
};

const ROW_ID = "inbox-row-";

const menuPanel = (h: H, menu: ContextMenuParts, rows: ReadonlyArray<MenuRow>) => [
  menu.backdrop(h.div).class("dropdown-scrim"),
  menu
    .positioner(h.div)
    .class("dropdown-layer")
    .children(
      menu
        .popup(h.div)
        .class("dropdown-panel thread-context-menu")
        .children(
          menu.mounted
            ? rows.map(({ label, value }) =>
                menu
                  .item({ element: h.div, value })
                  .key(value)
                  .class("model-menu-row dropdown-row")
                  .children(h.span.class("model-menu-name").children(label)),
              )
            : null,
        ),
    ),
];

/** Out of the list with no answer. */
const putAway = (h: H, item: InboxItem) => {
  const { id, version } = item;

  const put = (name: string, title: string, glyph: "clock" | "close", message: Msg) =>
    h.button
      .key(name)
      .class("icon-button")
      .attr("type", "button")
      .attr("title", title)
      .attr("aria-label", `${name}: ${item.title}`)
      .on("click", message)
      .children(icon(h, glyph, 16));

  if (item.later)
    return button(h, "Put back", InboxMessage.ClickedLater({ id, version, later: false }));

  return h.div.class("inbox-put").children(
    put(
      "Later",
      "Later: for a day, or until it changes",
      "clock",
      InboxMessage.ClickedLater({ id, version, later: true }),
    ),
    // This one has Dismiss as an answer: it ends the suggestion.
    item.kind === "edit"
      ? null
      : put(
          "Dismiss",
          "Dismiss: until there is something new. This answers nothing.",
          "close",
          InboxMessage.Dismissed({ id, version }),
        ),
  );
};

const row = (
  h: H,
  item: InboxItem,
  project: Project | undefined,
  menu: ContextMenuParts,
  shown: {
    readonly open: boolean;
    readonly unread: boolean;
    readonly error: string | null;
    readonly now: number;
  },
) => {
  const place = item.projectId === GENERAL_SCOPE ? "All projects" : (project?.name ?? "");
  const actions = item.later && item.dismissed === undefined ? [] : actionsOf(h, item);
  const { id } = item;

  // A chat has one name: it is the title already.
  const from = place === "" || place === item.title ? "" : `${place} · `;

  return (
    menu
      .trigger(h.div.attr("id", `${ROW_ID}${id}`))
      // The link inside takes the focus.
      .attr("tabindex", "-1")
      .class("inbox-item", shown.open && "inbox-open", actions.length > 2 && "inbox-wide")
      .children(
        lead(h, item, project),
        h.div.class("inbox-text").children(
          h.div.class("inbox-head").children(
            h.a
              .class("inbox-title")
              .attr("href", hrefOf(item))
              .attr("aria-current", shown.open ? "true" : undefined)
              .on("click", opens(item), { preventDefault: true })
              .children(item.title),
            h.span.class("inbox-from").children(`${from}${ago(item.at, shown.now)}`),
            shown.unread ? unreadDot(h) : null,
          ),
          item.asks === undefined ? null : h.p.class("inbox-asks").children(item.asks),
          item.text === null
            ? null
            : h.p
                .class("inbox-reason", item.ask?.whole === true && "inbox-note")
                .children(item.text),
          item.note === null ? null : h.p.class("inbox-reason inbox-note").children(item.note),
          ...(item.ask === null ? [] : askBody(h, item.ask)),
          item.change === null
            ? null
            : changeLine(h, item.asks === undefined ? item.change : { ...item.change, status: "" }),
          item.dismissed === undefined
            ? null
            : h.p.class("inbox-how").children(`You dismissed it. ${item.dismissed.says}`),
          shown.error === null
            ? null
            : h.p.class("inbox-reason danger").attr("role", "alert").children(shown.error),
        ),
        h.div.class("inbox-actions").children(putAway(h, item), actions),
      )
  );
};

/** An answer to read. It asks for nothing, so its one button only takes it away. */
const unreadRow = (
  h: H,
  unread: InboxUnread,
  project: Project | undefined,
  menu: ContextMenuParts,
  shown: { readonly open: boolean; readonly error: string | null; readonly now: number },
) => {
  const { at, projectId, text, threadId, title } = unread;
  const key = unreadKey(unread);

  return menu
    .trigger(h.div.attr("id", `${ROW_ID}${key.id}`))
    .attr("tabindex", "-1")
    .class("inbox-item", shown.open && "inbox-open")
    .children(
      lead(h, null, project),
      h.div.class("inbox-text").children(
        h.div.class("inbox-head").children(
          h.a
            .class("inbox-title")
            .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
            .attr("aria-current", shown.open ? "true" : undefined)
            .on("click", opensThread(projectId, threadId), { preventDefault: true })
            .children(title),
          h.span
            .class("inbox-from")
            .children(`${project === undefined ? "" : `${project.name} · `}${ago(at, shown.now)}`),
          unreadDot(h),
        ),
        text === null ? null : h.p.class("inbox-reason").children(text),
        shown.error === null
          ? null
          : h.p.class("inbox-reason danger").attr("role", "alert").children(shown.error),
      ),
      h.div
        .class("inbox-actions")
        .children(button(h, "Mark as read", InboxMessage.MarkedRead({ ...key, threadId, at }))),
    );
};

/** What an item that is over opens, when that is not only its thread. */
const PAST_OPENS: Partial<Record<InboxItem["kind"], string>> = {
  change: "See the changes",
  edit: "See all suggestions",
};

/** An item that is over. All of it is in its thread. */
const pastRow = (
  h: H,
  { endedAt, how, id, item }: InboxPast,
  project: Project | undefined,
  shown: { readonly open: boolean; readonly now: number },
) => {
  const place = item.projectId === GENERAL_SCOPE ? "All projects" : (project?.name ?? "");
  const from = place === "" || place === item.title ? "" : `${place} · `;
  const detail = item.ask === null ? null : detailOf(item.ask);
  const about = item.text ?? item.asks ?? null;
  const changes = item.kind === "change";

  return h.li
    .key(id)
    .class("inbox-item", shown.open && "inbox-open")
    .children(
      lead(h, item, project),
      h.div.class("inbox-text").children(
        h.div.class("inbox-head").children(
          h.a
            .class("inbox-title")
            .attr("href", pastHref(item))
            .attr("aria-current", shown.open ? "true" : undefined)
            .on("click", opens(item), { preventDefault: true })
            .children(item.title),
          h.span.class("inbox-from").children(`${from}${ago(endedAt, shown.now)}`),
        ),
        about === null ? null : h.p.class("inbox-reason").children(about),
        detail === null ? null : h.pre.class("inbox-detail inbox-past").children(detail),
        item.change === null ? null : changeLine(h, { ...item.change, status: "" }),
        h.p.class("inbox-how").children(how),
      ),
      h.div.class("inbox-actions").children(
        h.a
          .key("open")
          .class("button button-small")
          .attr("href", changes ? `${pastHref(item)}${CHANGES_HASH}` : pastHref(item))
          .on("click", opens(item, changes), { preventDefault: true })
          .children(PAST_OPENS[item.kind] ?? "Open the thread"),
      ),
    );
};

const groupTitle: Record<InboxGroup, string> = {
  waiting: "Waiting on you",
  review: "Finished changes",
  suggested: "Suggested by your agents",
};

const count = (total: number, what: string) => `${total} ${what}${total === 1 ? "" : "s"}`;

const nothing = (h: H, inbox: Inbox) =>
  h.div
    .class("inbox-none")
    .children(
      h.h2.children("Nothing needs you"),
      h.p.children(
        `${
          inbox.working === 0
            ? "No thread works now."
            : `${count(inbox.working, "thread")} ${inbox.working === 1 ? "works" : "work"} in ${count(inbox.workingProjects, "project")}.`
        } Questions and finished changes of all projects show up here.`,
      ),
    );

/** The item leaves the list at once, and comes back if the answer does not arrive. */
const gone = (
  answered: ReadonlyArray<typeof Answer.Type>,
  { id, version }: { readonly id: string; readonly version: string },
) => {
  const now = Date.now();

  return {
    answered: [
      ...answered.filter((item) => item.id !== id && now - item.at < ANSWER_MS),
      { id, version, at: now },
    ],
    error: null,
  };
};

export const InboxPage = Html.component({
  name: "InboxPage",
  props: Schema.Struct({
    /** The thread that is open beside the list. */
    threadId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    answered: Schema.Array(Answer),
    tab: Schema.Literals(["open", "history"]),
    suggested: Schema.Boolean,
    later: Schema.Boolean,
    error: Schema.NullOr(Schema.Struct({ id: Schema.String, text: Schema.String })),
    /** The row of the context menu. It stays while the menu goes away. */
    menu: Schema.NullOr(Schema.Struct({ id: Schema.String, open: Schema.Boolean })),
  }),
  message: InboxMessage,
  events: InboxEvents,
  queries: {
    inbox: { query: GetInbox, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
    history: {
      query: ListInboxHistory,
      args: ({ model }) => (model.tab === "history" ? {} : undefined),
    },
  },
})
  .make({
    init: () => ({
      answered: [],
      tab: "open" as const,
      suggested: false,
      later: false,
      error: null,
      menu: null,
    }),
    update: {
      Opened: ($, { changes, projectId, threadId }) =>
        $.emit(InboxEvents.Beside({ projectId, threadId, changes })),
      Answered: ($, { answer, id, inputId, threadId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          AnswerMcpInput.make({
            threadId: ThreadId.make(threadId),
            inputId,
            answers: { answer: { action: "accept", content: { answer } } },
          }).pipe(settled(id)),
        ),
      Decided: ($, { approvalId, decision, id, threadId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          AnswerApproval.make({
            threadId: ThreadId.make(threadId),
            approvalId,
            decision,
          }).pipe(settled(id)),
        ),
      ClickedMerge: ($, { id, threadId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          QueueMerge.make({ threadId: ThreadId.make(threadId), on: true }).pipe(settled(id)),
        ),
      Reverted: ($, { answer, id, projectId, recordId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          AnswerBrokenMerge.make({
            projectId: ProjectId.make(projectId),
            recordId,
            answer,
          }).pipe(settled(id)),
        ),
      DecidedEdit: ($, { action, editId, id, projectId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          DecideAgentEdit.make({
            projectId: ProjectId.make(projectId),
            editId,
            action,
          }).pipe(settled(id)),
        ),
      TriedAgain: ($, { id, threadId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          ResumeThread.make({ threadId: ThreadId.make(threadId) }).pipe(settled(id)),
        ),
      FinishedReminder: ($, { id, threadId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          RemindThread.make({ threadId: ThreadId.make(threadId), at: null }).pipe(settled(id)),
        ),
      MarkedRead: ($, { at, id, threadId, version }) =>
        $.evolve(gone($.model.answered, { id, version })).run(
          ReadThread.make({ threadId: ThreadId.make(threadId), read: at }).pipe(settled(id)),
        ),
      MarkedAllRead: ($, { listed }) =>
        $.evolve({
          answered: listed.reduce(
            (answered, one) => gone(answered, one).answered,
            $.model.answered,
          ),
          error: null,
        }).run(
          ReadAllThreads.make({}).pipe(settled(ALL_READ, "Could not mark all as read. Try again.")),
        ),
      OpenedMenu: ($, { id }) => $.evolve({ menu: { id, open: true } }),
      ClosedMenu: ($) => $.evolve({ menu: (menu) => menu && { ...menu, open: false } }),
      ClickedWindow: ($, { projectId, threadId }) =>
        $.run(
          OpenWindow.make({
            href: AppRoute.Thread.href({ params: { projectId, threadId } }),
          }).pipe(Command.asNoop),
        ),
      ClickedLater: ($, { id, later, version }) =>
        $.evolve({ error: null }).run(SetInboxLater.make({ id, version, later }).pipe(settled(id))),
      Dismissed: ($, { id, version }) =>
        $.evolve({ error: null }).run(
          SetInboxLater.make({ id, version, later: true, dismiss: true }).pipe(settled(id)),
        ),
      PickedTab: ($, { tab }) => $.evolve({ tab }),
      ToggledSuggested: ($) => $.evolve({ suggested: (open) => !open }),
      ToggledLater: ($) => $.evolve({ later: (open) => !open }),
      Saved: ($) => $.model,
      Failed: ($, { error, id }) =>
        $.evolve({
          answered: $.model.answered.filter((item) =>
            id === ALL_READ ? !item.id.startsWith(ALL_READ) : item.id !== id,
          ),
          error: { id, text: error },
        }),
    },
    view: (h, model) => {
      const now = Date.now();
      const { inbox } = h.queries;

      const projects = new Map(
        AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []).map(
          (project) => [String(project.id), project],
        ),
      );

      const stays = ({ id, version }: { readonly id: string; readonly version: string }) =>
        !model.answered.some(
          (done) => done.id === id && done.version === version && now - done.at < ANSWER_MS,
        );

      const isNew = (item: InboxItem) => {
        const unread = unreadOf(item);

        return item.unread === true && (unread === null || stays(unreadKey(unread)));
      };

      const list = (items: ReadonlyArray<InboxItem>, menu: ContextMenuParts) =>
        h.ul.class("inbox-list").children(
          items.map((item) =>
            h.li.key(item.id).children(
              row(h, item, projects.get(item.projectId), menu, {
                open: item.threadId !== null && item.threadId === h.props.threadId,
                unread: isNew(item),
                error:
                  model.error !== null &&
                  (model.error.id === item.id || model.error.id === `${ALL_READ}${item.threadId}`)
                    ? model.error.text
                    : null,
                now,
              }),
            ),
          ),
        );

      const inboxNow = AsyncResult.getOrElse(inbox, () => null);
      const listed = (inboxNow?.items ?? []).filter(stays);
      const unread = (inboxNow?.unread ?? []).filter((one) => stays(unreadKey(one)));
      const isAnyNew = unread.length > 0 || listed.some(isNew);

      const menuItem = listed.find(({ id }) => id === model.menu?.id);
      const menuUnread = unread.find((one) => unreadKey(one).id === model.menu?.id);

      const menuRows =
        menuItem !== undefined
          ? itemMenu(isNew(menuItem) ? menuItem : { ...menuItem, unread: false })
          : menuUnread !== undefined
            ? [windowRow(menuUnread.projectId, menuUnread.threadId), readRow(menuUnread)]
            : [];

      const folded = (
        key: string,
        title: string,
        items: ReadonlyArray<InboxItem>,
        open: boolean,
        message: Msg,
        menu: ContextMenuParts,
      ) =>
        items.length === 0
          ? null
          : h.section.key(key).children(
              h.button
                .class("inbox-fold")
                .attr("type", "button")
                .attr("aria-expanded", open ? "true" : "false")
                .on("click", message)
                .children(
                  `${title} · ${items.length}`,
                  icon(h, open ? "chevronDown" : "chevronRight", 14),
                ),
              open ? list(items, menu) : null,
            );

      const body = (menu: ContextMenuParts) =>
        AsyncResult.match(inbox, {
          onInitial: () => h.p.class("muted").children("Loading"),
          onFailure: () => h.p.class("muted").children("The inbox could not be loaded."),
          onSuccess: ({ value }) => {
            const inGroup = (name: InboxGroup) =>
              listed.filter((item) => item.group === name && !item.later);

            if (model.tab === "history") {
              const dismissed = listed
                .filter((item) => item.dismissed !== undefined)
                .toSorted((a, b) => (b.dismissed?.at ?? 0) - (a.dismissed?.at ?? 0));

              return h.div.class("inbox-groups").children(
                dismissed.length === 0
                  ? null
                  : h.section
                      .key("dismissed")
                      .children(
                        h.h2
                          .class("inbox-label")
                          .children(`Dismissed, still open · ${dismissed.length}`),
                        list(dismissed, menu),
                      ),
                AsyncResult.match(h.queries.history, {
                  onInitial: () => h.p.class("muted").children("Loading"),
                  onFailure: () => h.p.class("muted").children("The history could not be loaded."),
                  onSuccess: ({ value: past }) =>
                    past.items.length === 0
                      ? dismissed.length === 0
                        ? h.div
                            .class("inbox-none")
                            .children(
                              h.h2.children("No history yet"),
                              h.p.children(
                                "What you answer, merge or dismiss shows up here, and what ends without you.",
                              ),
                            )
                        : null
                      : h.section.key("past").children(
                          h.h2.class("inbox-label").children("Done"),
                          h.ul.class("inbox-list").children(
                            past.items.map((one) =>
                              pastRow(h, one, projects.get(one.item.projectId), {
                                open:
                                  one.item.threadId !== null &&
                                  one.item.threadId === h.props.threadId,
                                now,
                              }),
                            ),
                          ),
                        ),
                }),
              );
            }

            const main = (["waiting", "review"] as const).flatMap((name) => {
              const found = inGroup(name);

              return found.length === 0
                ? []
                : [
                    h.section
                      .key(name)
                      .children(
                        h.h2.class("inbox-label").children(`${groupTitle[name]} · ${found.length}`),
                        list(found, menu),
                      ),
                  ];
            });

            return h.div.class("inbox-groups").children(
              main.length === 0 && unread.length === 0 ? nothing(h, value) : main,
              unread.length === 0
                ? null
                : h.section.key("unread").children(
                    h.h2.class("inbox-label").children(`Unread messages · ${unread.length}`),
                    h.ul.class("inbox-list").children(
                      unread.map((one) =>
                        h.li.key(one.threadId).children(
                          unreadRow(h, one, projects.get(one.projectId), menu, {
                            open: one.threadId === h.props.threadId,
                            error: model.error?.id === unreadKey(one).id ? model.error.text : null,
                            now,
                          }),
                        ),
                      ),
                    ),
                  ),
              folded(
                "suggested",
                groupTitle.suggested,
                inGroup("suggested"),
                model.suggested,
                InboxMessage.ToggledSuggested(),
                menu,
              ),
              folded(
                "later",
                "Later",
                listed.filter((item) => item.later && item.dismissed === undefined),
                model.later,
                InboxMessage.ToggledLater(),
                menu,
              ),
            );
          },
        });

      return h.section.class("inbox").children(
        h.div.class("inbox-page").children(
          h.div.class("inbox-top").children(
            h.h1.class("page-title").children("Inbox"),
            h.div.class("inbox-tools").children(
              isAnyNew
                ? button(
                    h,
                    "Mark all as read",
                    InboxMessage.MarkedAllRead({
                      listed: [...unread, ...listed.flatMap((item) => unreadOf(item) ?? [])].map(
                        unreadKey,
                      ),
                    }),
                    "The answers in all threads of all projects",
                  )
                : null,
              segments(
                h,
                "Show",
                [
                  ["open", "Open"],
                  ["history", "History"],
                ],
                model.tab,
                (tab) => InboxMessage.PickedTab({ tab }),
              ),
            ),
          ),
          model.error?.id === ALL_READ
            ? h.p.class("save-notice bad").attr("role", "alert").children(model.error.text)
            : null,
          ContextMenu(h, {
            key: "inbox-menu",
            props: { open: menuRows.length > 0 && model.menu?.open === true, items: menuRows },
            onEmit: {
              RequestedOpen: ({ triggerId }) =>
                triggerId?.startsWith(ROW_ID) === true
                  ? InboxMessage.OpenedMenu({ id: triggerId.slice(ROW_ID.length) })
                  : undefined,
              RequestedClose: () => InboxMessage.ClosedMenu(),
              Picked: ({ value }) => menuRows.find((one) => one.value === value)?.message,
              Highlighted: () => undefined,
              Settled: () => undefined,
            },
            view: (menu) => h.div.children(body(menu), menuPanel(h, menu, menuRows)),
          }),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetInbox.layer,
      ListInboxHistory.layer,
      ListProjects.layer,
      AnswerMcpInput.layer,
      AnswerApproval.layer,
      QueueMerge.layer,
      ReadThread.layer,
      ReadAllThreads.layer,
      AnswerBrokenMerge.layer,
      DecideAgentEdit.layer,
      SetInboxLater.layer,
      RemindThread.layer,
      ResumeThread.layer,
    ]),
  );
