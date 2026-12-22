import { IssueId, ProjectId } from "@farstep/contract/Ids";
import {
  type Issue,
  issueProblem,
  issueStatus,
  type IssueStatus,
  openChanges,
} from "@farstep/contract/Issue";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteIssue,
  ListIssues,
  ListThreads,
  SaveIssue,
  SetIssueState,
  StartIssue,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, stateGlyph } from "../ui/Icons.ts";
import { ago, field } from "../ui/View.ts";

const FormField = Schema.Literals(["title", "body"]);

const Message = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { id: Schema.String },
  ClosedForm: {},
  ChangedField: { field: FormField, value: Schema.String },
  Submitted: {},
  ClickedIssue: { id: Schema.String },
  ClickedStart: { id: Schema.String },
  ClickedState: { id: Schema.String, state: Schema.Literals(["open", "closed"]) },
  ClickedDelete: { id: Schema.String },
  ToggledClosed: {},
  Saved: { ok: Schema.Boolean, closeForm: Schema.Boolean },
  Started: { threadId: Schema.NullOr(Schema.String) },
  ClickedThread: { threadId: Schema.String },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/** Opened: the owner picked a thread; the page shows it beside the chat. */
const Events = UiSchema.TaggedEnum({ Opened: { threadId: Schema.String } });

const Form = Schema.Struct({
  /** null: a new issue. */
  id: Schema.NullOr(Schema.String),
  title: Schema.String,
  body: Schema.String,
});

type Form = typeof Form.Type;

const emptyForm: Form = { id: null, title: "", body: "" };

const result = (closeForm: boolean) =>
  Command.match({
    onSuccess: () => Message.Saved({ ok: true, closeForm }),
    onFailure: () => Message.Saved({ ok: false, closeForm }),
  });

/** A plain press opens the thread beside the chat, where there is room; else the link works. */
const opens = (threadId: string) => (press: Html.PointerPayload) =>
  press.meta ||
  press.ctrl ||
  press.shift ||
  press.alt ||
  !globalThis.matchMedia("(min-width: 1100px) and (hover: hover)").matches
    ? undefined
    : Message.ClickedThread({ threadId });

const threadLink = (h: H, thread: Pick<ThreadSummary, "id" | "projectId">) =>
  h.a
    .attr(
      "href",
      AppRoute.Thread.href({ params: { projectId: thread.projectId, threadId: thread.id } }),
    )
    .on("click", opens(thread.id), { preventDefault: true });

const changeWord: Record<ThreadSummary["state"], string> = {
  WaitingOnYou: "Needs you",
  ReadyForReview: "Ready to merge",
  Working: "Working",
  Landing: "Merging",
  Idle: "Open",
  Resolved: "Merged",
};

/** One open change: the thread's title, where it goes and its size. */
const changeRow = (h: H, thread: ThreadSummary, now: number) =>
  threadLink(h, thread)
    .key(thread.id)
    .class("issue-row")
    .children(
      h.span
        .class("rail-thread-glyph")
        .children(icon(h, thread.change === undefined ? "pullRequest" : "merge", 15)),
      h.span
        .class("issue-row-text")
        .children(
          h.span.class("issue-row-title").children(thread.title),
          h.span
            .class("issue-row-sub")
            .children(
              thread.change === undefined
                ? "Pull request on GitHub"
                : [
                    h.span.children(`${thread.change.repository} · `),
                    h.span.class("change-add").children(`+${thread.change.insertions}`),
                    " ",
                    h.span.class("change-del").children(`−${thread.change.deletions}`),
                  ],
            ),
        ),
      h.span
        .class("rail-thread-meta", thread.state === "ReadyForReview" && "signal")
        .children(changeWord[thread.state]),
      h.span.class("rail-thread-meta").children(ago(thread.updatedAt, now)),
    );

const statusGlyph = (h: H, status: IssueStatus, thread: ThreadSummary | undefined) =>
  status === "Closed"
    ? h.span.class("glyph").children(icon(h, "check", 15, 2))
    : status === "Open" || thread === undefined
      ? h.span.class("glyph issue-open-dot")
      : stateGlyph(h, thread.state);

/** The open row of an issue: its description and what the owner can do with it. */
const issueDetail = (h: H, issue: Issue, thread: ThreadSummary | undefined) => {
  const active = thread !== undefined && thread.state !== "Resolved";

  return h.div.class("issue-detail").children(
    issue.body === ""
      ? h.p.class("issue-body muted").children("No description.")
      : h.p.class("issue-body").children(issue.body),
    thread === undefined
      ? null
      : threadLink(h, thread)
          .class("issue-thread")
          .children(icon(h, "thread", 14, 1.7), h.span.children(thread.title)),
    h.div.class("button-row").children(
      issue.state === "open" && !active
        ? h.button
            .class("button button-primary button-small")
            .attr("type", "button")
            .attr("title", "Start a thread that works on this issue")
            .disabled(h.isRunning(StartIssue))
            .on("click", Message.ClickedStart({ id: issue.id }))
            .children(thread === undefined ? "Start work" : "Start again")
        : null,
      h.button
        .class("button button-small")
        .attr("type", "button")
        .on(
          "click",
          Message.ClickedState({
            id: issue.id,
            state: issue.state === "open" ? "closed" : "open",
          }),
        )
        .children(issue.state === "open" ? "Close" : "Reopen"),
      h.button
        .class("button button-quiet button-small")
        .attr("type", "button")
        .on("click", Message.ClickedEdit({ id: issue.id }))
        .children("Edit"),
      h.button
        .class("button button-quiet button-small")
        .attr("type", "button")
        .on("click", Message.ClickedDelete({ id: issue.id }))
        .children("Delete"),
    ),
  );
};

const issueRow = (
  h: H,
  issue: Issue,
  thread: ThreadSummary | undefined,
  expanded: boolean,
  now: number,
) => {
  const status = issueStatus(issue, thread);

  return h.div
    .key(issue.id)
    .class("issue", expanded && "issue-on", issue.state === "closed" && "issue-closed")
    .children(
      h.button
        .class("issue-row")
        .attr("type", "button")
        .attr("aria-expanded", expanded ? "true" : "false")
        .on("click", Message.ClickedIssue({ id: issue.id }))
        .children(
          h.span.class("rail-thread-glyph").children(statusGlyph(h, status, thread)),
          h.span
            .class("issue-row-text")
            .children(
              h.span
                .class("issue-row-title")
                .children(h.span.class("issue-number").children(`#${issue.number}`), issue.title),
            ),
          status === "Open" || status === "Closed"
            ? null
            : h.span
                .class("rail-thread-meta", status === "Ready for review" && "signal")
                .children(status),
          h.span.class("rail-thread-meta").children(ago(issue.updatedAt, now)),
        ),
      expanded ? issueDetail(h, issue, thread) : null,
    );
};

const form = (h: H, draft: Form, notice: string | null) =>
  h.form
    .class("issue-form")
    .on("submit", Message.Submitted(), { preventDefault: true })
    .children(
      field(
        h,
        "Title",
        h.input
          .attr("placeholder", "What is wrong, or what do you want?")
          .attr("aria-label", "Issue title")
          .value(draft.title)
          .on("input", ({ value }) => Message.ChangedField({ field: "title", value })),
      ),
      field(
        h,
        "Description",
        h.textarea
          .attr("rows", "5")
          .attr("placeholder", "Steps, links, what done looks like. The agent reads this.")
          .attr("aria-label", "Issue description")
          .value(draft.body)
          .on("input", ({ value }) => Message.ChangedField({ field: "body", value })),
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
          .disabled(h.isRunning(SaveIssue))
          .children(draft.id === null ? "Create issue" : "Save issue"),
      ),
    );

/**
 * The project chat's Issues panel: the changes that wait for the owner, then
 * the project's issues. An issue starts a thread; the thread's change closes it.
 */
export const IssuesPanel = Html.component({
  name: "IssuesPanel",
  props: Schema.Struct({ projectId: Schema.String, now: Schema.Number }),
  model: Schema.Struct({
    open: Schema.Boolean,
    form: Form,
    expanded: Schema.NullOr(Schema.String),
    showClosed: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    issues: {
      query: ListIssues,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({
      open: false,
      form: emptyForm,
      expanded: null,
      showClosed: false,
      notice: null,
    }),
    update: {
      ClickedNew: ($) => $.evolve({ open: true, form: emptyForm, notice: null }),
      ClickedEdit: ($, { id }) => {
        const issue = AsyncResult.getOrElse($.queries.issues, (): ReadonlyArray<Issue> => []).find(
          (item) => item.id === id,
        );

        return issue === undefined
          ? $.model
          : $.evolve({
              open: true,
              form: { id: issue.id, title: issue.title, body: issue.body },
              notice: null,
            });
      },
      ClosedForm: ($) => $.evolve({ open: false, notice: null }),
      ChangedField: ($, { field: name, value }) =>
        $.evolve({ form: (draft) => ({ ...draft, [name]: value }) }),
      Submitted: ($) => {
        const draft = $.model.form;
        const problem = issueProblem(draft.title, draft.body);

        if (problem !== null) return $.evolve({ notice: problem });

        return $.evolve({ notice: null }).run(
          SaveIssue.make({
            projectId: ProjectId.make($.props.projectId),
            issueId: draft.id === null ? null : IssueId.make(draft.id),
            title: draft.title,
            body: draft.body,
          }).pipe(result(true)),
        );
      },
      ClickedIssue: ($, { id }) => $.evolve({ expanded: $.model.expanded === id ? null : id }),
      ClickedStart: ($, { id }) =>
        $.evolve({ notice: null }).run(
          StartIssue.make({
            projectId: ProjectId.make($.props.projectId),
            issueId: IssueId.make(id),
          }).pipe(
            Command.match({
              onSuccess: (issue) => Message.Started({ threadId: issue.threadId }),
              onFailure: () => Message.Started({ threadId: null }),
            }),
          ),
        ),
      ClickedState: ($, { id, state }) =>
        $.run(
          SetIssueState.make({
            projectId: ProjectId.make($.props.projectId),
            issueId: IssueId.make(id),
            state,
          }).pipe(result(false)),
        ),
      ClickedDelete: ($, { id }) =>
        $.evolve({ expanded: null }).run(
          DeleteIssue.make({
            projectId: ProjectId.make($.props.projectId),
            issueId: IssueId.make(id),
          }).pipe(result(false)),
        ),
      ToggledClosed: ($) => $.evolve({ showClosed: !$.model.showClosed }),
      Saved: ($, { ok, closeForm }) =>
        ok
          ? closeForm
            ? $.evolve({ open: false, form: emptyForm, notice: null })
            : $.evolve({ notice: null })
          : $.evolve({ notice: "Could not save. Try again." }),
      Started: ($, { threadId }) =>
        threadId === null
          ? $.evolve({ notice: "Could not start the thread. Try again." })
          : $.emit(Events.Opened({ threadId })),
      ClickedThread: ($, { threadId }) => $.emit(Events.Opened({ threadId })),
    },
    view: (h, model) => {
      const now = h.props.now;
      const issues = AsyncResult.getOrElse(h.queries.issues, (): ReadonlyArray<Issue> => []);

      const threads = AsyncResult.getOrElse(
        h.queries.threads,
        (): ReadonlyArray<ThreadSummary> => [],
      );

      const byId = new Map(threads.map((thread) => [String(thread.id), thread]));
      const changes = openChanges(threads.filter((thread) => thread.kind === "worker"));
      const open = issues.filter((issue) => issue.state === "open");
      const closed = issues.filter((issue) => issue.state === "closed");

      const rows = (list: ReadonlyArray<Issue>) =>
        list.map((issue) =>
          issueRow(
            h,
            issue,
            issue.threadId === null ? undefined : byId.get(issue.threadId),
            model.expanded === issue.id,
            now,
          ),
        );

      return h.div.class("issues").children(
        h.section
          .class("issues-section")
          .children(
            h.h2.class("rail-label issues-label").children("Changes to review"),
            changes.length === 0
              ? h.p.class("issues-none").children("No open changes.")
              : h.div
                  .class("issues-list")
                  .children(changes.map((thread) => changeRow(h, thread, now))),
          ),
        h.section.class("issues-section").children(
          h.div.class("issues-head").children(
            h.h2.class("rail-label issues-label").children("Issues"),
            model.open
              ? null
              : h.button
                  .class("button button-small")
                  .attr("type", "button")
                  .on("click", Message.ClickedNew())
                  .children(icon(h, "plus", 14), "New issue"),
          ),
          model.open ? form(h, model.form, model.notice) : null,
          !model.open && model.notice !== null
            ? h.p.class("save-notice").children(model.notice)
            : null,
          open.length === 0 && !model.open
            ? h.p
                .class("issues-none")
                .children(
                  issues.length === 0
                    ? "No issues yet. Write down a bug or an idea, then start a thread on it when you are ready."
                    : "No open issues.",
                )
            : h.div.class("issues-list").children(rows(open)),
          closed.length === 0
            ? null
            : h.button
                .class("issues-closed-toggle")
                .attr("type", "button")
                .attr("aria-expanded", model.showClosed ? "true" : "false")
                .on("click", Message.ToggledClosed())
                .children(
                  icon(h, model.showClosed ? "chevronDown" : "chevronRight", 14),
                  `${closed.length} closed`,
                ),
          model.showClosed && closed.length > 0
            ? h.div.class("issues-list").children(rows(closed))
            : null,
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListIssues.layer,
      ListThreads.layer,
      SaveIssue.layer,
      SetIssueState.layer,
      DeleteIssue.layer,
      StartIssue.layer,
    ]),
  );
