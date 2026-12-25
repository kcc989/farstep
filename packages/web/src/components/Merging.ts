import { Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  EMPTY_MERGES,
  type MergeGrant,
  MergeRule,
  type MergeRules,
  mergeRuleText,
} from "@farstep/contract/Merge";
import { MergeMethod } from "@farstep/contract/Project";
import { ThreadState } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetMerges, LandThread, QueueMerge, SaveMergeRule } from "../client/Rpc.ts";

/**
 * Merging: what holds, in Project settings, and the button on a change. The queue is in
 * the Threads panel (ThreadsPanel.ts).
 * The server checks all of it again; nothing here decides about a merge.
 */

/** "9:44 PM", with the day when it is not today. */
export const clockOf = (at: number, now: number) => {
  const date = new Date(at);
  const today = date.toDateString() === new Date(now).toDateString();

  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  return today ? time : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
};

export const mergeFailure = (error: Error) =>
  error instanceof Invalid ? error.message : "Could not save. Try again.";

export const grantText = (grant: MergeGrant, now: number) =>
  `Merges without asking until ${clockOf(grant.until, now)}${grant.by === null ? "" : `, allowed by ${grant.by.name}`}${grant.allPaths ? ". Also the files that always ask." : ""}`;

const RuleMessage = UiSchema.TaggedEnum({
  ClickedAsk: {},
  Saved: { error: Schema.NullOr(Schema.String) },
});

/** A rule to save: of the project (null) or of one repository. */
const OneRule = Schema.Struct({ repository: Schema.NullOr(Schema.String), rule: MergeRule });

type OneRule = typeof OneRule.Type;

/** The rules that let changes merge by themselves. */
const automatic = ({ project, repositories }: MergeRules): ReadonlyArray<OneRule> =>
  [
    { repository: null, rule: project },
    ...Object.entries(repositories).map(([repository, rule]) => ({ repository, rule })),
  ].filter(({ rule }) => rule.mode === "auto");

const askAgain = (projectId: string, { repository, rule }: OneRule) =>
  SaveMergeRule.make({
    projectId: ProjectId.make(projectId),
    repository,
    // The conditions stay for a later "auto".
    rule: { ...rule, mode: "ask" },
  }).pipe(
    Command.match({
      onSuccess: () => RuleMessage.Saved({ error: null }),
      onFailure: (error) => RuleMessage.Saved({ error: mergeFailure(error) }),
    }),
  );

const METHOD_TEXT: Record<MergeMethod, string | null> = {
  auto: null,
  squash: "Changes go in as one commit.",
  merge: "Changes go in with a merge commit.",
  rebase: "Changes go in by a rebase.",
};

/**
 * How changes merge, when a person said in a chat that it is not the usual way: each merge asks, and
 * each repository says how it goes in. There is nothing to set here, only a way back.
 */
export const MergeSettings = Html.component({
  name: "MergeSettings",
  props: Schema.Struct({ projectId: Schema.String, mergeMethod: MergeMethod }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** Rules that still have to ask again: one is saved after the other. */
    left: Schema.Array(OneRule),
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
    init: () => ({ error: null, left: [] }),
    update: {
      ClickedAsk: ($) => {
        const merges = AsyncResult.getOrElse($.queries.merges, () => EMPTY_MERGES);
        const [first, ...left] = automatic(merges.rules);

        return first === undefined
          ? $.model
          : $.evolve({ error: null, left }).run(askAgain($.props.projectId, first));
      },
      Saved: ($, { error }) => {
        const [next, ...left] = $.model.left;

        return error !== null || next === undefined
          ? $.evolve({ error, left: [] })
          : $.evolve({ left }).run(askAgain($.props.projectId, next));
      },
    },
    view: (h, model) => {
      if (AsyncResult.isFailure(h.queries.merges))
        return h.p.class("setting-sub").children("Farstep could not load how changes merge.");

      const { rules } = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);
      const method = METHOD_TEXT[h.props.mergeMethod];
      const merges = automatic(rules).length > 0;

      if (!merges && method === null && model.error === null) return h.span.class("merge-none");

      const facts = [
        ...(merges
          ? [
              mergeRuleText(rules.project),
              ...Object.entries(rules.repositories).map(
                ([slug, rule]) => `${slug} has its own rule. ${mergeRuleText(rule)}`,
              ),
            ]
          : []),
        ...(method === null ? [] : [method]),
      ];

      return h.div
        .class("setting")
        .children(
          h.div
            .class("setting-line")
            .children(
              h.h2.class("setting-title").children("Merges"),
              merges
                ? h.button
                    .class("button")
                    .attr("type", "button")
                    .disabled(h.isRunning(SaveMergeRule))
                    .on("click", RuleMessage.ClickedAsk())
                    .children("Ask me each time")
                : null,
            ),
          h.div.children(facts.map((text) => h.p.key(text).class("setting-sub").children(text))),
          model.error === null
            ? null
            : h.p.class("save-notice bad").attr("role", "alert").children(model.error),
        );
    },
  })
  .pipe(Component.provide([GetMerges.layer, SaveMergeRule.layer]));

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
