import type { CheckSummary } from "@farstep/contract/Checks";
import { changeStatus, storedCommits } from "@farstep/contract/ChangeStatus";
import { ProjectId } from "@farstep/contract/Ids";
import type { Review } from "@farstep/contract/ReviewAgent";
import {
  attemptsWith,
  changesOf,
  isTrying,
  rivalsOf,
  taskTitle,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import { ListChecks, ListReviews, ListThreads, ResolveThread } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { stateGlyph } from "../ui/Icons.ts";
import { clipMarkdown } from "../ui/LiveText.ts";
import { money, stateLabel } from "../ui/View.ts";
import { codeBlock } from "./Code.ts";
import { mergeFailure } from "./Merging.ts";
import { pictureLinks } from "./Picture.ts";

/** The attempts at one task side by side, and the choice of the one to keep. */

const Message = UiSchema.TaggedEnum({
  /** Keeping one closes the others, so it asks once more. */
  Asked: { threadId: Schema.NullOr(Schema.String) },
  Kept: { threadId: Schema.String },
  Saved: { error: Schema.NullOr(Schema.String) },
});

type Message = typeof Message.Type;

type H = Html.H<Message>;

/** What an attempt is now, in the words of the choice once there is one. */
const wordOf = (thread: ThreadSummary) => {
  if (thread.attempt?.kept === true) return "Kept";

  if (thread.attempt?.kept === false) return "Closed";

  return thread.state === "ReadyForReview" || (thread.state === "Idle" && !isTrying(thread))
    ? "Ended"
    : stateLabel[thread.state];
};

const factsOf = (
  thread: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  now: number,
) => {
  const changes = changesOf(thread);

  const sum = (of: "files" | "insertions" | "deletions") =>
    changes.reduce((total, change) => total + change[of], 0);

  const status = thread.attempt?.kept === false ? null : changeStatus(thread, checks, reviews, now);

  return {
    size:
      changes.length === 0
        ? null
        : { files: sum("files"), added: sum("insertions"), removed: sum("deletions") },
    status,
    cost: thread.spend === undefined ? null : money(thread.spend.costUsd),
  };
};

const attemptCard = (
  h: H,
  thread: ThreadSummary,
  { cost, size, status }: ReturnType<typeof factsOf>,
  {
    asked,
    here,
    rivals,
  }: { readonly asked: boolean; readonly here: boolean; readonly rivals: number },
) => {
  const report = thread.report;
  const words = thread.state === "Working" ? (thread.doing ?? null) : null;

  return h.section
    .key(thread.id)
    .class("pr-card attempt-card", thread.attempt?.kept === false && "attempt-closed")
    .children(
      h.div
        .class("pr-card-head")
        .children(
          stateGlyph(h, thread.state),
          h.h3.class("attempt-name").children(`Attempt ${thread.attempt?.number ?? 1}`),
          h.span.class("spacer"),
          h.span.children(wordOf(thread)),
        ),
      report === null
        ? h.p
            .class("pull-none")
            .children(words ?? (isTrying(thread) ? "No report yet" : "No report"))
        : Markdown.view(
            h,
            MarkdownParser.parseMarkdownLenient(clipMarkdown(report.summary, 600), { islands: {} })
              .document,
            {
              views: {
                ...pictureLinks(),
                CodeBlock: (_, block, index) =>
                  codeBlock(h, block, `${thread.id}-attempt-${index}`),
              },
            },
          ).class("prose attempt-report"),
      h.p
        .class("attempt-facts")
        .children(
          size === null
            ? h.span.key("size").children("No code changes")
            : h.span
                .key("size")
                .children(
                  `${size.files} file${size.files === 1 ? "" : "s"} `,
                  h.span.class("change-add").children(`+${size.added}`),
                  " ",
                  h.span.class("change-del").children(`−${size.removed}`),
                ),
          status === null
            ? null
            : h.span.key("status").class("change-status", status.tone).children(status.text),
          cost === null ? null : h.span.key("cost").children(cost),
        ),
      h.div.class("pr-card-actions").children(
        ...(asked
          ? [
              h.button
                .key("sure")
                .class("button button-primary")
                .attr("type", "button")
                .on("click", Message.Kept({ threadId: thread.id }))
                .children(
                  `Keep it and close ${rivals === 1 ? "the other" : `the other ${rivals}`}`,
                ),
              h.button
                .key("no")
                .class("button")
                .attr("type", "button")
                .on("click", Message.Asked({ threadId: null }))
                .children("Cancel"),
            ]
          : [
              here
                ? null
                : h.a
                    .key("open")
                    .class("button")
                    .attr(
                      "href",
                      AppRoute.Thread.href({
                        params: { projectId: thread.projectId, threadId: thread.id },
                      }),
                    )
                    .children("Open"),
              rivals === 0
                ? null
                : h.button
                    .key("keep")
                    .class("button")
                    .attr("type", "button")
                    .on("click", Message.Asked({ threadId: thread.id }))
                    .children("Keep this one"),
            ]),
      ),
    );
};

/** Where the choice stands, over the attempts. */
const leadOf = (attempts: ReadonlyArray<ThreadSummary>) => {
  const kept = attempts.find(({ attempt }) => attempt?.kept === true);

  if (kept !== undefined)
    return `You kept attempt ${kept.attempt?.number ?? 1}. The others are closed, and their branches stay.`;

  const working = attempts.filter(
    (thread) => rivalsOf(thread, attempts).length > 0 && isTrying(thread),
  ).length;

  const then =
    "Keep one, and Farstep stops the others and closes their changes. Nothing merges by itself before that.";

  return working === 0
    ? then
    : `${working} of ${attempts.length} still ${working === 1 ? "works" : "work"}. ${then}`;
};

export const AttemptsPanel = Html.component({
  name: "AttemptsPanel",
  props: Schema.Struct({ projectId: Schema.String, threadId: Schema.String }),
  model: Schema.Struct({
    asked: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    reviews: {
      query: ListReviews,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId), threadId: null }),
    },
    checks: {
      query: ListChecks,
      args: ({ props, queries }) => {
        const threads = AsyncResult.getOrElse(
          queries.threads,
          (): ReadonlyArray<ThreadSummary> => [],
        );

        const thread = threads.find(({ id }) => id === props.threadId);

        const commits =
          thread === undefined ? [] : attemptsWith(thread, threads).flatMap(storedCommits);

        return commits.length === 0
          ? undefined
          : { projectId: ProjectId.make(props.projectId), commits };
      },
    },
  },
})
  .make({
    init: () => ({ asked: null, error: null }),
    update: {
      Asked: ($, { threadId }) => $.evolve({ asked: threadId, error: null }),
      Kept: ($, { threadId }) => {
        const thread = AsyncResult.getOrElse(
          $.queries.threads,
          (): ReadonlyArray<ThreadSummary> => [],
        ).find(({ id }) => id === threadId);

        return thread === undefined
          ? $.model
          : $.evolve({ asked: null, error: null }).run(
              ResolveThread.make({ threadId: thread.id, resolved: false, keep: true }).pipe(
                Command.match({
                  onSuccess: () => Message.Saved({ error: null }),
                  onFailure: (error: Error) => Message.Saved({ error: mergeFailure(error) }),
                }),
              ),
            );
      },
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const threads = AsyncResult.getOrElse(
        h.queries.threads,
        (): ReadonlyArray<ThreadSummary> => [],
      );

      const thread = threads.find(({ id }) => id === h.props.threadId);
      const attempts = thread === undefined ? [] : attemptsWith(thread, threads);
      const checks = AsyncResult.getOrElse(h.queries.checks, (): ReadonlyArray<CheckSummary> => []);
      const reviews = AsyncResult.getOrElse(h.queries.reviews, (): ReadonlyArray<Review> => []);
      const now = Date.now();

      return h.div.class("thread-main thread-pulls").children(
        thread === undefined
          ? h.div.class("page-loading").children("Loading")
          : h.div.class("pulls-column attempts-column").children(
              h.div
                .key("head")
                .class("attempts-head")
                .children(
                  h.h2.class("pull-title").children(taskTitle(thread)),
                  h.p.class("attempts-lead").children(leadOf(attempts)),
                  model.error === null
                    ? null
                    : h.p.class("composer-notice").attr("role", "alert").children(model.error),
                ),
              h.div
                .key("all")
                .class("attempts-grid")
                .children(
                  attempts.map((one) =>
                    attemptCard(h, one, factsOf(one, checks, reviews, now), {
                      asked: model.asked === one.id,
                      here: one.id === thread.id,
                      rivals: rivalsOf(one, attempts).length,
                    }),
                  ),
                ),
            ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListThreads.layer,
      ListReviews.layer,
      ListChecks.layer,
      ResolveThread.layer,
    ]),
  );
