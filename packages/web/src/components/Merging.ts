import { Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  allowedLabel,
  EMPTY_MERGES,
  type HeldMerge,
  isBroken,
  type MergeGrant,
  type MergeRecord,
  MergeRule,
  mergeRuleOf,
  mergeRuleProblem,
  type QueuedMerge,
} from "@farstep/contract/Merge";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  AnswerBrokenMerge,
  GetMerges,
  GrantMerges,
  ListThreads,
  QueueMerge,
  SaveMergeRule,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { segments, toggle } from "../ui/Settings.ts";
import { ago } from "../ui/View.ts";

/**
 * Merging: the rule and the grant in Project settings, and the queue in the Threads panel.
 * The server checks all of it again; nothing here decides about a merge.
 */

const HOUR = 60 * 60_000;

/** "9:44 PM", with the day when it is not today. */
export const clockOf = (at: number, now: number) => {
  const date = new Date(at);
  const today = date.toDateString() === new Date(now).toDateString();

  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  return today ? time : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
};

const failure = (error: Error) =>
  error instanceof Invalid ? error.message : "Could not save. Try again.";

const RuleMessage = UiSchema.TaggedEnum({
  PickedScope: { repository: Schema.String },
  /** The whole rule with one choice changed. Null: the repository follows the project again. */
  ChangedRule: { rule: Schema.NullOr(MergeRule) },
  PickedHours: { hours: Schema.String },
  ToggledAllPaths: {},
  ClickedGrant: {},
  ClickedEnd: {},
  Saved: { error: Schema.NullOr(Schema.String) },
});

type RuleMsg = typeof RuleMessage.Type;

type RuleH = Html.H<RuleMsg>;

/** The whole project, in the menu of repositories. */
const PROJECT = "";

const GRANT_HOURS = [
  ["1", "1 hour"],
  ["3", "3 hours"],
  ["8", "8 hours"],
  ["24", "24 hours"],
] as const;

const saved = Command.match({
  onSuccess: () => RuleMessage.Saved({ error: null }),
  onFailure: (error: Error) => RuleMessage.Saved({ error: failure(error) }),
});

const row = (h: RuleH, label: string, sub: string, control: View.Input<RuleMsg>) =>
  h.div
    .key(label)
    .class("merge-row")
    .children(
      h.div
        .class("merge-row-text")
        .children(
          h.span.class("setting-row-label").children(label),
          h.span.class("setting-sub").children(sub),
        ),
      control,
    );

const grantBox = (
  h: RuleH,
  grant: MergeGrant | null,
  draft: { readonly hours: string; readonly allPaths: boolean },
  now: number,
) =>
  h.div.class("setting").children(
    h.div.children(
      h.h2.class("setting-title").children("Merge without asking for a while"),
      h.p
        .class("setting-sub")
        .children(
          "For when you are away. Finished changes merge when their checks pass, whatever the rule above says. It ends by itself.",
        ),
    ),
    grant === null
      ? h.div.class("merge-grant").children(
          segments(h, "How long", GRANT_HOURS, draft.hours, (hours) =>
            RuleMessage.PickedHours({ hours }),
          ),
          h.label
            .class("merge-check")
            .children(
              h.input
                .attr("type", "checkbox")
                .checked(draft.allPaths)
                .on("change", RuleMessage.ToggledAllPaths()),
              "Also the files that always ask",
            ),
          h.button
            .class("button")
            .attr("type", "button")
            .disabled(h.isRunning(GrantMerges))
            .on("click", RuleMessage.ClickedGrant())
            .children("Allow"),
        )
      : h.div
          .class("merge-grant")
          .children(
            icon(h, "clock", 15),
            h.span.class("merge-grant-text").children(grantText(grant, now)),
            h.button
              .class("button")
              .attr("type", "button")
              .disabled(h.isRunning(GrantMerges))
              .on("click", RuleMessage.ClickedEnd())
              .children("End now"),
          ),
  );

const grantText = (grant: MergeGrant, now: number) =>
  `Merges without asking until ${clockOf(grant.until, now)}${grant.by === null ? "" : `, allowed by ${grant.by.name}`}${grant.allPaths ? ". Also the files that always ask." : ""}`;

const ruleRows = (h: RuleH, rule: MergeRule) => {
  const change = (next: Partial<MergeRule>) =>
    RuleMessage.ChangedRule({ rule: { ...rule, ...next } });

  return [
    segments(
      h,
      "Merge finished changes",
      [
        ["ask", "Ask me each time"],
        ["auto", "By itself"],
      ],
      rule.mode,
      (mode) => change({ mode }),
    ),
    rule.mode === "ask"
      ? null
      : h.div.class("merge-rows").children(
          h.p
            .class("setting-sub")
            .children(
              "A change merges by itself when its thread reports that it is done, its checks passed and its review has no open high finding. It asks you when one of these does not hold:",
            ),
          row(
            h,
            "It has checks",
            "Off: a change in a repository with no checks merges too.",
            toggle(
              h,
              "It has checks",
              rule.needsChecks,
              change({ needsChecks: !rule.needsChecks }),
            ),
          ),
          row(
            h,
            "It is proved to work",
            "On: the verifier ran the finished change, and every scenario passed. Turn it on in Review agents.",
            toggle(
              h,
              "It is proved to work",
              rule.needsProof,
              change({ needsProof: !rule.needsProof }),
            ),
          ),
          row(
            h,
            "Its size is under the limit",
            "Added and removed lines together. Empty: any size.",
            h.input
              .class("merge-lines")
              .attr("type", "number")
              .attr("min", "1")
              .attr("aria-label", "Most changed lines")
              .value(rule.maxLines === null ? "" : String(rule.maxLines))
              .on("change", ({ value }) =>
                change({ maxLines: value.trim() === "" ? null : Number(value) }),
              ),
          ),
          h.label.class("field").children(
            h.span.class("setting-row-label").children("It changes none of these files"),
            h.textarea
              .class("mono")
              .attr("rows", "6")
              .attr("aria-label", "Files that always ask, one pattern on each line")
              .value(rule.askPaths.join("\n"))
              .on("change", ({ value }) =>
                change({
                  askPaths: [...new Set(value.split("\n").map((path) => path.trim()))].filter(
                    (path) => path !== "",
                  ),
                }),
              ),
            h.span.class("field-hint").children("One pattern on each line."),
          ),
        ),
  ];
};

/** The merge rule and the grant. Each choice is saved at once. */
export const MergeSettings = Html.component({
  name: "MergeSettings",
  props: Schema.Struct({ projectId: Schema.String, repositories: Schema.Array(Schema.String) }),
  model: Schema.Struct({
    scope: Schema.String,
    hours: Schema.String,
    allPaths: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: RuleMessage,
  queries: {
    merges: {
      query: GetMerges,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ scope: PROJECT, hours: "3", allPaths: false, error: null }),
    update: {
      PickedScope: ($, { repository }) => $.evolve({ scope: repository, error: null }),
      ChangedRule: ($, { rule }) => {
        const problem = rule === null ? null : mergeRuleProblem(rule);

        return problem === null
          ? $.evolve({ error: null }).run(
              SaveMergeRule.make({
                projectId: ProjectId.make($.props.projectId),
                repository: $.model.scope === PROJECT ? null : $.model.scope,
                rule,
              }).pipe(saved),
            )
          : $.evolve({ error: problem });
      },
      PickedHours: ($, { hours }) => $.evolve({ hours }),
      ToggledAllPaths: ($) => $.evolve({ allPaths: (on) => !on }),
      ClickedGrant: ($) =>
        $.evolve({ error: null }).run(
          GrantMerges.make({
            projectId: ProjectId.make($.props.projectId),
            // A minute less: a clock that is a little ahead must not pass the limit.
            until: Date.now() + Number($.model.hours) * HOUR - 60_000,
            allPaths: $.model.allPaths,
          }).pipe(saved),
        ),
      ClickedEnd: ($) =>
        $.evolve({ error: null }).run(
          GrantMerges.make({
            projectId: ProjectId.make($.props.projectId),
            until: null,
            allPaths: false,
          }).pipe(saved),
        ),
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const { projectId, repositories } = h.props;

      // The switches must not show a rule that is not the real one.
      if (!AsyncResult.isSuccess(h.queries.merges))
        return h.p
          .class("setting-sub")
          .children(
            AsyncResult.isFailure(h.queries.merges)
              ? "The merge rule could not be loaded."
              : "Loading the merge rule",
          );

      const { rules, grant } = h.queries.merges.value;
      const own = model.scope === PROJECT || rules.repositories[model.scope] !== undefined;
      const rule = model.scope === PROJECT ? rules.project : mergeRuleOf(rules, model.scope);

      return h.div.class("merge-settings").children(
        h.div.class("setting").children(
          h.div.class("setting-head").children(
            h.div.children(
              h.h2.class("setting-title").children("Merge finished changes"),
              h.p
                .class("setting-sub")
                .children(
                  "Only a person can change this. Changes merge one at a time, each brought up to date and checked again first.",
                ),
            ),
            h.a
              .class("button button-quiet")
              .attr("href", AppRoute.Project.href({ params: { projectId } }))
              .children("See the queue"),
          ),
          repositories.length < 2
            ? null
            : h.select
                .attr("aria-label", "Which repositories")
                .on("change", ({ value }) => RuleMessage.PickedScope({ repository: value }))
                .children(
                  [PROJECT, ...repositories].map((slug) =>
                    h.option
                      .key(slug)
                      .attr("value", slug)
                      .selected(slug === model.scope)
                      .children(
                        slug === PROJECT
                          ? "All repositories"
                          : `${slug}${rules.repositories[slug] === undefined ? "" : " (own rule)"}`,
                      ),
                  ),
                ),
          model.scope === PROJECT
            ? null
            : row(
                h,
                "Its own rule",
                "Off: it follows the rule for all repositories.",
                toggle(
                  h,
                  "Its own rule",
                  own,
                  RuleMessage.ChangedRule({ rule: own ? null : rule }),
                ),
              ),
          own ? ruleRows(h, rule) : null,
          model.error === null
            ? null
            : h.p.class("save-notice bad").attr("role", "alert").children(model.error),
        ),
        grantBox(h, grant, model, Date.now()),
      );
    },
  })
  .pipe(Component.provide([GetMerges.layer, SaveMergeRule.layer, GrantMerges.layer]));

const QueueEvents = UiSchema.TaggedEnum({ Opened: { threadId: ThreadId } });

const QueueMessage = UiSchema.TaggedEnum({
  ClickedThread: { threadId: Schema.String },
  Queued: { threadId: Schema.String, on: Schema.Boolean },
  Answered: { recordId: Schema.String, answer: Schema.Literals(["revert", "dismiss"]) },
  ClickedEnd: {},
  ToggledRecords: {},
  Saved: { error: Schema.NullOr(Schema.String) },
});

type QueueMsg = typeof QueueMessage.Type;

type QueueH = Html.H<QueueMsg>;

const answered = Command.match({
  onSuccess: () => QueueMessage.Saved({ error: null }),
  onFailure: (error: Error) => QueueMessage.Saved({ error: failure(error) }),
});

/** A thread's name. It opens beside the chat where there is room; else the link works. */
const threadLink = (h: QueueH, projectId: string, threadId: string, title: string) =>
  h.a
    .class("merge-item-title")
    .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
    .on(
      "click",
      (press) =>
        press.meta ||
        press.ctrl ||
        press.shift ||
        press.alt ||
        !globalThis.matchMedia("(min-width: 1100px) and (hover: hover)").matches
          ? undefined
          : QueueMessage.ClickedThread({ threadId }),
      { preventDefault: true },
    )
    .children(title);

const small = (h: QueueH, label: string, message: QueueMsg) =>
  h.button.class("button button-small").attr("type", "button").on("click", message).children(label);

const queueRow = (h: QueueH, projectId: string, item: QueuedMerge) =>
  h.div
    .key(item.id)
    .class("merge-item")
    .children(
      h.span
        .class("rail-thread-glyph")
        .children(icon(h, item.state === "merging" ? "merge" : "clock", 15)),
      h.div
        .class("merge-item-text")
        .children(
          threadLink(h, projectId, item.threadId, item.title),
          h.span.class("merge-item-note").children(item.note),
        ),
      small(h, "Take out", QueueMessage.Queued({ threadId: item.threadId, on: false })),
    );

const heldRow = (h: QueueH, projectId: string, item: HeldMerge, title: string) =>
  h.div
    .key(`${item.threadId}:${item.repository}`)
    .class("merge-item")
    .children(
      h.span.class("rail-thread-glyph").children(h.span.class("glyph glyph-waiting")),
      h.div
        .class("merge-item-text")
        .children(
          threadLink(h, projectId, item.threadId, title),
          h.span.class("merge-item-note").children(item.reason),
        ),
      small(h, "Merge", QueueMessage.Queued({ threadId: item.threadId, on: true })),
    );

const brokenRow = (h: QueueH, projectId: string, record: MergeRecord) =>
  h.div
    .key(record.id)
    .class("merge-item merge-broken")
    .children(
      h.span.class("rail-thread-glyph danger").children(icon(h, "failed", 15)),
      h.div.class("merge-item-text").children(
        threadLink(h, projectId, record.threadId, record.title),
        h.span
          .class("merge-item-note")
          .attr("title", record.problem ?? "")
          .children(`${record.repository} failed after this merged. The queue waits.`),
        h.div
          .class("button-row")
          .children(
            record.revertThreadId === null
              ? small(h, "Revert", QueueMessage.Answered({ recordId: record.id, answer: "revert" }))
              : threadLink(h, projectId, record.revertThreadId, "See the revert"),
            small(
              h,
              "Go on without a revert",
              QueueMessage.Answered({ recordId: record.id, answer: "dismiss" }),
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

const recordRow = (h: QueueH, projectId: string, record: MergeRecord, now: number) => {
  const after = AFTER[record.after];

  return h.div
    .key(record.id)
    .class("merge-item")
    .children(
      h.span.class("rail-thread-glyph").children(icon(h, "check", 15, 2)),
      h.div
        .class("merge-item-text")
        .children(
          threadLink(h, projectId, record.threadId, record.title),
          h.span
            .class("merge-item-note")
            .children(`${allowedLabel(record.allowed)}${after === null ? "" : `, ${after}`}`),
        ),
      h.span.class("rail-thread-meta").children(ago(record.at, now)),
    );
};

/** At the top of the Threads panel: a grant, what broke, what asks, the queue and the last merges. */
export const MergePanel = Html.component({
  name: "MergePanel",
  props: Schema.Struct({ projectId: Schema.String, now: Schema.Number }),
  model: Schema.Struct({ records: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
  message: QueueMessage,
  events: QueueEvents,
  queries: {
    merges: {
      query: GetMerges,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ records: false, error: null }),
    update: {
      ClickedThread: ($, { threadId }) =>
        $.emit(QueueEvents.Opened({ threadId: ThreadId.make(threadId) })),
      Queued: ($, { threadId, on }) =>
        $.run(QueueMerge.make({ threadId: ThreadId.make(threadId), on }).pipe(answered)),
      Answered: ($, { recordId, answer }) =>
        $.run(
          AnswerBrokenMerge.make({
            projectId: ProjectId.make($.props.projectId),
            recordId,
            answer,
          }).pipe(answered),
        ),
      ClickedEnd: ($) =>
        $.run(
          GrantMerges.make({
            projectId: ProjectId.make($.props.projectId),
            until: null,
            allPaths: false,
          }).pipe(answered),
        ),
      ToggledRecords: ($) => $.evolve({ records: (open) => !open }),
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const { projectId, now } = h.props;
      const merges = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);

      const threads = AsyncResult.getOrElse(
        h.queries.threads,
        (): ReadonlyArray<ThreadSummary> => [],
      );

      const titles = new Map(threads.map((thread) => [String(thread.id), thread.title]));
      const broken = merges.records.filter(isBroken);
      const { grant, held, queue, records } = merges;

      if (grant === null && held.length + queue.length + records.length === 0)
        return h.div.class("merge-none");

      const part = (label: string, rows: ReadonlyArray<View.Input<QueueMsg>>) =>
        rows.length === 0
          ? null
          : h.section
              .key(label)
              .class("merge-part")
              .children(h.h2.class("rail-label").children(label), ...rows);

      return h.div.class("merge-panel").children(
        grant === null
          ? null
          : h.div
              .class("merge-strip")
              .children(
                icon(h, "clock", 15),
                h.span.class("merge-grant-text").children(grantText(grant, now)),
                small(h, "End now", QueueMessage.ClickedEnd()),
              ),
        model.error === null
          ? null
          : h.p.class("save-notice bad").attr("role", "alert").children(model.error),
        part(
          "Broke the default branch",
          broken.map((record) => brokenRow(h, projectId, record)),
        ),
        part(
          "Needs your yes to merge",
          held.map((item) =>
            heldRow(h, projectId, item, titles.get(item.threadId) ?? item.repository),
          ),
        ),
        part(
          "Merge queue",
          queue.map((item) => queueRow(h, projectId, item)),
        ),
        records.length === 0
          ? null
          : h.button
              .class("issues-closed-toggle")
              .attr("type", "button")
              .attr("aria-expanded", model.records ? "true" : "false")
              .on("click", QueueMessage.ToggledRecords())
              .children(
                icon(h, model.records ? "chevronDown" : "chevronRight", 14),
                `${records.length} merged lately`,
              ),
        model.records
          ? h.div
              .class("merge-part")
              .children(records.map((record) => recordRow(h, projectId, record, now)))
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      GetMerges.layer,
      ListThreads.layer,
      QueueMerge.layer,
      AnswerBrokenMerge.layer,
      GrantMerges.layer,
    ]),
  );

const ReadyMessage = UiSchema.TaggedEnum({
  Clicked: { on: Schema.Boolean },
  Saved: { error: Schema.NullOr(Schema.String) },
});

/** Beside Merge on a change: put it in the queue, or take it out. */
export const MergeWhenReady = Html.component({
  name: "MergeWhenReady",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The thread rests, and its change is open. */
    ready: Schema.Boolean,
  }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: ReadyMessage,
  queries: {
    merges: {
      query: GetMerges,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ error: null }),
    update: {
      Clicked: ($, { on }) =>
        $.evolve({ error: null }).run(
          QueueMerge.make({ threadId: ThreadId.make($.props.threadId), on }).pipe(
            Command.match({
              onSuccess: () => ReadyMessage.Saved({ error: null }),
              onFailure: (error: Error) => ReadyMessage.Saved({ error: failure(error) }),
            }),
          ),
        ),
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const { queue } = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);
      const item = queue.find(({ threadId }) => threadId === h.props.threadId);

      if (item === undefined && !h.props.ready) return h.span.class("merge-none");

      return h.span.class("merge-ready").children(
        h.button
          .class("button")
          .attr("type", "button")
          .attr(
            "title",
            item === undefined
              ? "It waits for its place, is brought up to date, and merges when its checks pass"
              : item.note,
          )
          .disabled(h.isRunning(QueueMerge))
          .on("click", ReadyMessage.Clicked({ on: item === undefined }))
          .children(item === undefined ? "Merge when ready" : "Take out of the queue"),
        model.error === null
          ? null
          : h.span.class("save-notice bad").attr("role", "alert").children(model.error),
      );
    },
  })
  .pipe(Component.provide([GetMerges.layer, QueueMerge.layer]));
