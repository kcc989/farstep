import { ThreadId } from "@farstep/contract/Ids";
import type { ChangeCommit, DiffFile, ThreadDiff } from "@farstep/contract/Review";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import { GetChangeAbout } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";
import { codeBlock } from "./Code.ts";
import { ChangeExplanation } from "./Explain.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";
import { pictureLinks } from "./Picture.ts";

/** What a change is, under its merge card: its text, its commits and its files. */

/** A longer list shows only this many rows until a person opens it. */
const ROWS = 8;

const Message = UiSchema.TaggedEnum({
  ShowedCommits: {},
  ShowedFiles: {},
  ClickedReview: {},
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
});

type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  /** Read the diff. */
  Reviewed: {},
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
});

type H = Html.H<Message>;

/** A list one row over the limit shows whole: the button to open it would take the same room. */
const isLong = (rows: ReadonlyArray<unknown>) => rows.length > ROWS + 1;

const STATUS: Readonly<Record<DiffFile["status"], string>> = {
  added: "New",
  modified: "",
  removed: "Deleted",
  renamed: "Renamed",
};

const heading = (h: H, name: string, count: number) =>
  h.h3
    .class("pull-heading")
    .children(name, count === 0 ? null : h.span.class("pull-count").children(String(count)));

const more = (h: H, text: string, message: Message) =>
  h.button.class("pull-more").attr("type", "button").on("click", message).children(text);

const commitRow = (h: H, commit: ChangeCommit, now: number) =>
  h.li
    .key(commit.sha)
    .class("pull-row")
    .children(
      h.span.class("pull-row-name").attr("title", commit.title).children(commit.title),
      h.span.class("pull-sha").children(commit.sha.slice(0, 7)),
      h.span.class("pull-row-note").children(commit.at === 0 ? "" : ago(commit.at, now)),
    );

export const ChangeDetails = Html.component({
  name: "ChangeDetails",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The change of a thread with several; null: its only one. */
    repository: Schema.NullOr(Schema.String),
    /** The newest commit of the change; null when it is not known. */
    head: Schema.NullOr(Schema.String),
    /** The change is open, so its thread can explain it. */
    open: Schema.Boolean,
    /** What the thread knows before the rest is read. */
    files: Schema.Number,
    /** Where the diff is, when it is not beside this page: on the page of the change's thread. */
    diffHref: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ allCommits: Schema.Boolean, allFiles: Schema.Boolean }),
  message: Message,
  events: Events,
  queries: {
    about: {
      query: GetChangeAbout,
      args: ({ props }) => ({
        threadId: ThreadId.make(props.threadId),
        repository: props.repository ?? undefined,
        about: true,
      }),
    },
  },
})
  .make({
    init: () => ({ allCommits: false, allFiles: false }),
    update: {
      ShowedCommits: ($) => $.evolve({ allCommits: true }),
      ShowedFiles: ($) => $.evolve({ allFiles: true }),
      ClickedReview: ($) => $.emit(Events.Reviewed()),
      OpenedPage: ($, page) => $.emit(Events.OpenedPage(page)),
    },
    view: (h, model) => {
      const { diffHref, head, open, projectId, repository, threadId } = h.props;
      const now = Date.now();
      const read = lastGood(h.queries.about);

      const loading = AsyncResult.isInitial(h.queries.about);

      const found = AsyncResult.getOrElse(h.queries.about, (): ThreadDiff => ({
        diff: null,
        problem: null,
      }));

      // A deployment from before this page gives only the files.
      const { about, diff } = found;
      const commits = about?.commits ?? [];
      const files = diff?.files ?? [];
      const shownCommits = model.allCommits || !isLong(commits) ? commits : commits.slice(-ROWS);
      const shownFiles = model.allFiles || !isLong(files) ? files : files.slice(0, ROWS);

      const toDiff = () =>
        diffHref === null
          ? h.button.attr("type", "button").on("click", Message.ClickedReview())
          : h.a.attr("href", diffHref);

      const loadingLine = h.p.class("pull-none").children("Loading");

      return h.div.class("pull-details").children(
        h.section
          .key("description")
          .class("pull-section")
          .children(
            loading || about !== undefined ? heading(h, "Description", 0) : null,
            loading
              ? loadingLine
              : about === undefined
                ? null
                : about.description.trim() === ""
                  ? h.p.class("pull-none").children("No description")
                  : Markdown.view(
                      h,
                      MarkdownParser.parseMarkdownLenient(about.description, { islands: {} })
                        .document,
                      {
                        views: {
                          ...pictureLinks(),
                          CodeBlock: (_, block, index) =>
                            codeBlock(h, block, `${threadId}-${repository ?? ""}-about-${index}`),
                        },
                      },
                    ).class("prose"),
            ChangeExplanation(h, {
              key: `explanation-${threadId}-${repository ?? ""}`,
              props: { projectId, threadId, repository, head, open },
              onEmit: { OpenedPage: (page) => Message.OpenedPage(page) },
            }),
          ),
        commits.length === 0
          ? null
          : h.section
              .key("commits")
              .class("pull-section")
              .children(
                heading(h, "Commits", commits.length),
                h.div
                  .class("pull-list")
                  .children(
                    shownCommits.length < commits.length
                      ? more(
                          h,
                          `Show ${commits.length - shownCommits.length} earlier commits`,
                          Message.ShowedCommits(),
                        )
                      : null,
                    h.ul
                      .class("pull-rows")
                      .children(shownCommits.map((commit) => commitRow(h, commit, now))),
                  ),
              ),
        h.section
          .key("files")
          .class("pull-section")
          .children(
            h.div
              .class("pull-section-head")
              .children(
                heading(h, "Files changed", diff === null ? h.props.files : files.length),
                h.span.class("spacer"),
                toDiff()
                  .class("button button-small")
                  .attr("title", "Read the diff and comment on lines")
                  .attr("data-review", "")
                  .children("Review changes"),
              ),
            AsyncResult.isFailure(read)
              ? loadFailed(h, read, "This change did not load")
              : loading
                ? loadingLine
                : files.length === 0
                  ? h.p.class("pull-none").children(found.problem ?? "No files changed")
                  : h.div.class("pull-list").children(
                      h.ul.class("pull-rows").children(
                        shownFiles.map((file) =>
                          h.li.key(file.path).children(
                            toDiff()
                              .class("pull-row pull-file")
                              .attr("title", file.path)
                              .children(
                                h.span
                                  .class("pull-file-path")
                                  // The end of a long path says more. The marks keep its signs in order.
                                  .children(`\u200E${file.path}\u200E`),
                                STATUS[file.status] === ""
                                  ? null
                                  : h.span.class("pull-row-note").children(STATUS[file.status]),
                                h.span.class("spacer"),
                                h.span
                                  .class("pull-row-count")
                                  .children(
                                    h.span.class("change-add").children(`+${file.additions}`),
                                    h.span.class("change-del").children(`−${file.deletions}`),
                                  ),
                                icon(h, "chevronRight", 12, 2),
                              ),
                          ),
                        ),
                      ),
                      shownFiles.length < files.length
                        ? more(
                            h,
                            `Show ${files.length - shownFiles.length} more files`,
                            Message.ShowedFiles(),
                          )
                        : null,
                    ),
            diff?.truncated === true
              ? h.p.class("pull-none").children("Only a part of the files is here.")
              : null,
          ),
      );
    },
  })
  .pipe(Component.provide([GetChangeAbout.layer]));
