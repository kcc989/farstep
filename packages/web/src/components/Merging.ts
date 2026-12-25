import { Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  EMPTY_MERGES,
  type MergeGrant,
  MergeRule,
  mergeRuleOf,
  mergeRuleProblem,
} from "@farstep/contract/Merge";
import { ThreadState } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetMerges, GrantMerges, LandThread, QueueMerge, SaveMergeRule } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { segments, toggle } from "../ui/Settings.ts";
import { Dropdown } from "./Dropdown.ts";

/**
 * Merging: the rule and the grant in Project settings, and the button on a change. The queue is in
 * the Threads panel (ThreadsPanel.ts).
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

export const mergeFailure = (error: Error) =>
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
  onFailure: (error: Error) => RuleMessage.Saved({ error: mergeFailure(error) }),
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

export const grantText = (grant: MergeGrant, now: number) =>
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
                  "Only a person can change this. A change that you say yes to merges when its checks pass. The others go one at a time, each brought up to date and checked again first.",
                ),
            ),
            h.a
              .class("button button-quiet")
              .attr("href", AppRoute.Project.href({ params: { projectId } }))
              .children("See the queue"),
          ),
          repositories.length < 2
            ? null
            : Dropdown(h, {
                key: "scope",
                props: {
                  label: "Which repositories",
                  options: [PROJECT, ...repositories].map((slug) => ({
                    value: slug,
                    label:
                      slug === PROJECT
                        ? "All repositories"
                        : `${slug}${rules.repositories[slug] === undefined ? "" : " (own rule)"}`,
                  })),
                  value: model.scope,
                },
                onEmit: { Picked: ({ value }) => RuleMessage.PickedScope({ repository: value }) },
              }),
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

const MergeMessage = UiSchema.TaggedEnum({
  Clicked: { on: Schema.Boolean },
  Saved: { error: Schema.NullOr(Schema.String) },
});

/** Merge on a change: it goes in the queue, and the same button takes it out. */
export const MergeButton = Html.component({
  name: "MergeButton",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    state: ThreadState,
    label: Schema.String,
    title: Schema.String,
    /** Over the message box, beside the chip of the change. */
    chip: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: MergeMessage,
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
      Clicked: ($, { on }) => {
        const threadId = ThreadId.make($.props.threadId);

        const answered = {
          onSuccess: () => MergeMessage.Saved({ error: null }),
          onFailure: (error: Error) => MergeMessage.Saved({ error: mergeFailure(error) }),
        };

        return $.evolve({ error: null }).run(
          on
            ? LandThread.make({ threadId }).pipe(Command.match(answered))
            : QueueMerge.make({ threadId, on }).pipe(Command.match(answered)),
        );
      },
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const { label, state, threadId, title } = h.props;
      const { held, queue } = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);
      const item = queue.find((queued) => queued.threadId === threadId);

      // After a merge that did not work, the thread waits for the person, who can try it again.
      const isReady =
        state === "ReadyForReview" ||
        (state === "WaitingOnYou" && held.some((kept) => kept.threadId === threadId));

      if (item === undefined && !isReady) return h.span.class("merge-none");

      return h.span.class(h.props.chip === true ? "merge-chip" : "merge-ready").children(
        item === undefined
          ? null
          : h.span.class("change-base").attr("role", "status").children(item.note),
        h.button
          .class("button", item === undefined && "button-primary")
          .attr("type", "button")
          .attr("title", item === undefined ? title : "It stays open, and you can merge it later")
          .disabled(h.isRunning(QueueMerge) || h.isRunning(LandThread))
          .on("click", MergeMessage.Clicked({ on: item === undefined }))
          .children(item === undefined ? label : "Take out of the queue"),
        model.error === null
          ? null
          : h.span.class("save-notice bad").attr("role", "alert").children(model.error),
      );
    },
  })
  .pipe(Component.provide([GetMerges.layer, LandThread.layer, QueueMerge.layer]));
