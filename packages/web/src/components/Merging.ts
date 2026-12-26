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
import { Menu } from "effect/ui/kit";
import { GetMerges, LandThread, QueueMerge, SaveMergeRule } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";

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

const NOW = "now";

const NowMessage = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean }, Picked: {} });

const NowEvents = UiSchema.TaggedEnum({ Picked: {} });

/**
 * The small menu beside the merge button while a review runs: a merge that does not wait for it.
 * It stands in a `merge-split`, after the button.
 */
export const MergeNow = Html.component({
  name: "MergeNow",
  props: Schema.Struct({
    /** "Merge now", or "Merge all now". */
    label: Schema.String,
    disabled: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: NowMessage,
  events: NowEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open }),
    Picked: ($) => $.evolve({ open: false }).emit(NowEvents.Picked()),
  },
  view: (h, model) =>
    Menu(h, {
      props: {
        open: model.open,
        items: [{ value: NOW, label: h.props.label }],
        disabled: h.props.disabled ?? false,
        align: "end",
        sideOffset: 6,
        collisionPadding: 8,
      },
      onEmit: {
        RequestedOpen: () => NowMessage.Toggled({ open: true }),
        RequestedClose: () => NowMessage.Toggled({ open: false }),
        Picked: () => NowMessage.Picked(),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (menu) =>
        h.span.class("merge-now").children(
          menu
            .trigger({ element: h.button })
            .class("button merge-now-button")
            .attr("aria-label", "More ways to merge")
            .children(icon(h, "chevronDown", 14, 2)),
          menu.backdrop(h.div).class("dropdown-scrim"),
          menu
            .positioner(h.div)
            .class("dropdown-layer")
            .children(
              menu
                .popup(h.div)
                .class("dropdown-panel")
                .attr("aria-label", "More ways to merge")
                .children(
                  menu.mounted
                    ? menu
                        .item({ element: h.div, value: NOW })
                        .class("model-menu-row dropdown-row")
                        .attr("title", "Does not wait for the review")
                        .children(h.span.class("model-menu-name").children(h.props.label))
                    : null,
                ),
            ),
        ),
    }),
});

export const AFTER_REVIEW_TITLE =
  "It merges by itself when the review finds no serious problem and the checks pass";

const MergeMessage = UiSchema.TaggedEnum({
  Clicked: { what: Schema.Literals(["now", "verified", "out"]) },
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
    /** A review of the change runs: the merge waits for it, unless the person picks "Merge now". */
    reviewing: Schema.Boolean,
    /** Over the message box. The chip of the change beside it says how its merge goes. */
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
      Clicked: ($, { what }) => {
        const threadId = ThreadId.make($.props.threadId);

        const answered = {
          onSuccess: () => MergeMessage.Saved({ error: null }),
          onFailure: (error: Error) => MergeMessage.Saved({ error: mergeFailure(error) }),
        };

        const next = $.evolve({ error: null });

        switch (what) {
          case "now":
            return next.run(LandThread.make({ threadId }).pipe(Command.match(answered)));
          case "verified":
            return next.run(
              QueueMerge.make({ threadId, on: true, afterReviews: true }).pipe(
                Command.match(answered),
              ),
            );
          case "out":
            return next.run(QueueMerge.make({ threadId, on: false }).pipe(Command.match(answered)));
        }
      },
      Saved: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const { label, reviewing, state, threadId, title } = h.props;
      const { held, queue } = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);
      const item = queue.find((queued) => queued.threadId === threadId);

      // After a merge that did not work, the thread waits for the person, who can try it again.
      const isReady =
        state === "ReadyForReview" ||
        (state === "WaitingOnYou" && held.some((kept) => kept.threadId === threadId));

      const chip = h.props.chip === true;
      const canPress = chip ? item === undefined && isReady : item !== undefined || isReady;

      if (!canPress && (!chip || model.error === null)) return h.span.class("merge-none");

      const busy = h.isRunning(QueueMerge) || h.isRunning(LandThread);

      const act = (what: "now" | "verified" | "out", text: string, says: string, primary = false) =>
        h.button
          .class("button", primary && "button-primary")
          .attr("type", "button")
          .attr("title", says)
          .disabled(busy)
          .on("click", MergeMessage.Clicked({ what }))
          .children(text);

      const main =
        item !== undefined
          ? act("out", "Take out of the queue", "It stays open, and you can merge it later")
          : reviewing
            ? act("verified", `${label} when verified`, AFTER_REVIEW_TITLE)
            : act("now", label, title, true);

      return h.span.class(chip ? "merge-chip" : "merge-ready").children(
        item === undefined || chip
          ? null
          : h.span.class("change-base").attr("role", "status").children(item.note),
        // A change that merges already waits for no review.
        !canPress
          ? null
          : reviewing && (item === undefined || item.state === "waiting")
            ? h.span.class("merge-split").children(
                main,
                MergeNow(h, {
                  props: { label: `${label} now`, disabled: busy },
                  onEmit: { Picked: () => MergeMessage.Clicked({ what: "now" }) },
                }),
              )
            : main,
        model.error === null
          ? null
          : h.span.class("save-notice bad").attr("role", "alert").children(model.error),
      );
    },
  })
  .pipe(Component.provide([GetMerges.layer, LandThread.layer, QueueMerge.layer]));
