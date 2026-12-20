import type { Credential } from "@farstep/contract/Credential";
import { ProjectId } from "@farstep/contract/Ids";
import type { ThreadState, ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetProject, ListCredentials, ListThreads } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { stateGlyph } from "../ui/Icons.ts";
import { ago, modelLabel, prNumber, stateLabel } from "../ui/View.ts";

const OverviewMessage = UiSchema.TaggedEnum({});

type H = Html.H<typeof OverviewMessage.Type>;

const threadHref = (thread: ThreadSummary) =>
  AppRoute.Thread.href({ params: { projectId: thread.projectId, threadId: thread.id } });

/** A waiting thread is a card: why it waits, and the action that unblocks it. */
const waitingCard = (h: H, thread: ThreadSummary, now: number) => {
  const signIn = thread.reauthUrl !== null;

  return h.article
    .key(thread.id)
    .class("wait-card")
    .children(
      h.div
        .class("wait-card-meta")
        .children(
          h.span.class(signIn && "signal").children(signIn ? "Sign-in needed" : "Waiting on you"),
          h.span.children("·"),
          h.span.children(`${ago(thread.updatedAt, now)} ago`),
        ),
      h.a.class("wait-card-title").attr("href", threadHref(thread)).children(thread.title),
      h.p
        .class("wait-card-body")
        .children(thread.waitingReason ?? "The worker asked a question. Reply in the thread."),
      h.div.class("button-row").children(
        signIn
          ? h.a
              .class("button button-primary")
              .attr("href", thread.reauthUrl ?? "")
              .children("Sign in again")
          : null,
        h.a
          .class(signIn ? "button" : "button button-primary")
          .attr("href", threadHref(thread))
          .children(signIn ? "Open thread" : "Reply in thread"),
      ),
    );
};

/** The quiet line under a row's title: what the worker reported, or where it is. */
const rowLine = (thread: ThreadSummary) => {
  if (thread.report !== null) return thread.report.summary;

  if (thread.state === "Landing") return "Merging when GitHub allows";

  return thread.branch === null ? "Starting" : `On ${thread.branch}`;
};

const prPart = (thread: ThreadSummary) => {
  if (thread.prUrl !== null) return `PR #${prNumber(thread.prUrl)}`;

  return thread.branch === null ? "No PR yet" : "Branch pushed";
};

const rowMeta = (thread: ThreadSummary, credentials: ReadonlyArray<Credential>, now: number) =>
  [
    prPart(thread),
    thread.model === null ? null : modelLabel(thread.model, credentials),
    ago(thread.updatedAt, now),
  ]
    .filter((part) => part !== null)
    .join(" · ");

const row = (h: H, thread: ThreadSummary, credentials: ReadonlyArray<Credential>, now: number) =>
  h.div
    .key(thread.id)
    .class("ov-row")
    .children(
      h.span.class("ov-row-glyph").children(stateGlyph(h, thread.state)),
      h.a
        .class("ov-row-main")
        .attr("href", threadHref(thread))
        .children(
          h.span
            .class("ov-row-head")
            .children(
              h.span.class("ov-row-title").children(thread.title),
              h.span.class("ov-row-meta").children(rowMeta(thread, credentials, now)),
            ),
          h.span.class("ov-row-line").children(rowLine(thread)),
          thread.state === "Working"
            ? h.span.class("rail-progress ov-row-progress").attr("aria-hidden", "true")
            : null,
        ),
      thread.state === "ReadyForReview" && thread.prUrl !== null
        ? h.a
            .class("button button-small")
            .attr("href", thread.prUrl)
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .children("Review")
        : null,
    );

const groups: ReadonlyArray<ThreadState> = ["ReadyForReview", "Working", "Landing", "Idle"];

/** The overview: every worker thread of a project, grouped by state, needs-you first. */
export const OverviewPage = Html.component({
  name: "OverviewPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: OverviewMessage,
  queries: {
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    credentials: { query: ListCredentials, args: () => ({}) },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) => {
      const credentials = AsyncResult.getOrElse(
        h.queries.credentials,
        (): ReadonlyArray<Credential> => [],
      );

      const project = AsyncResult.getOrElse(h.queries.project, () => null);
      const chat = AppRoute.Project.href({ params: { projectId: h.props.projectId } });

      return AsyncResult.match(h.queries.threads, {
        onInitial: () => h.div.class("page-loading").children("Loading threads"),
        onFailure: () => h.div.class("page-loading").children("Threads could not be loaded."),
        onSuccess: ({ value }) => {
          const now = Date.now();
          const workers = value.filter((thread) => thread.kind === "worker");
          const waiting = workers.filter((thread) => thread.state === "WaitingOnYou");
          const open = workers.filter((thread) => thread.state !== "Resolved").length;
          const resolved = workers.length - open;

          const summary = [
            `${open} open ${open === 1 ? "thread" : "threads"}`,
            resolved === 0 ? null : `${resolved} resolved`,
            project === null || project.model === null
              ? null
              : `Default model ${modelLabel(project.model, credentials)}`,
          ]
            .filter((part) => part !== null)
            .join(" · ");

          return h.div.class("page-scroll").children(
            h.div.class("page page-wide").children(
              h.div
                .class("page-head")
                .children(
                  h.div
                    .class("page-head-text")
                    .children(
                      h.h1
                        .class("page-title page-title-overview")
                        .children(
                          h.span.class("desktop-only").children("Overview"),
                          h.span.class("mobile-only").children("Threads"),
                        ),
                      h.p.class("page-sub").children(summary),
                    ),
                  h.div
                    .class("page-head-actions")
                    .children(
                      h.a
                        .class("button desktop-only")
                        .attr("href", chat)
                        .children("Message project"),
                      h.a.class("button button-primary").attr("href", chat).children("New thread"),
                    ),
                ),
              workers.length === 0
                ? h.div
                    .class("empty")
                    .children(
                      h.h2.class("empty-title").children("No worker threads yet"),
                      h.p.children(
                        "Tell the project what you need in its chat. It starts a thread for each task, and each thread opens a pull request.",
                      ),
                    )
                : null,
              waiting.length === 0
                ? null
                : h.section
                    .class("ov-section")
                    .children(
                      h.h2
                        .class("ov-label")
                        .children(
                          h.span.class("dot-signal"),
                          "Waiting on you",
                          h.span.class("ov-count").children(String(waiting.length)),
                        ),
                      h.div
                        .class("wait-grid")
                        .children(waiting.map((thread) => waitingCard(h, thread, now))),
                    ),
              ...groups.map((state) => {
                const members = workers
                  .filter((thread) => thread.state === state)
                  .toSorted(
                    (a, b) =>
                      Number(b.starred === true) - Number(a.starred === true) ||
                      b.updatedAt - a.updatedAt,
                  );

                if (members.length === 0) return null;

                return h.section
                  .key(state)
                  .class("ov-section")
                  .children(
                    h.h2
                      .class("ov-label")
                      .children(
                        stateLabel[state],
                        h.span.class("ov-count").children(String(members.length)),
                      ),
                    h.div
                      .class("ov-group")
                      .children(members.map((thread) => row(h, thread, credentials, now))),
                  );
              }),
            ),
          );
        },
      });
    },
  })
  .pipe(Component.provide([ListThreads.layer, GetProject.layer, ListCredentials.layer]));
