import { Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  EMPTY_MERGES,
  MergeRule,
  type MergeRules,
  type Merges,
  mergeRuleText,
} from "@farstep/contract/Merge";
import { MergeMethod } from "@farstep/contract/Project";
import { ThreadState, type ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Menu } from "effect/ui/kit";
import { GetMerges, LandThread, QueueMerge, SaveMergeRule } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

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
      const read = lastGood(h.queries.merges);

      if (AsyncResult.isFailure(read)) return loadFailed(h, read, "How changes merge did not load");

      if (AsyncResult.isInitial(h.queries.merges)) return h.span.class("merge-none");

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

const FORCE = "Force merge";

/** now: it does not wait for the review. force: it waits for nothing. */
const OtherWay = Schema.Literals(["now", "force"]);

type OtherWay = typeof OtherWay.Type;

const WAY_TITLES: Readonly<Record<OtherWay, string>> = {
  now: "Does not wait for the review",
  force: "Does not wait for checks or reviews",
};

const NowMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  Picked: { way: OtherWay },
});

const NowEvents = UiSchema.TaggedEnum({ Picked: { way: OtherWay } });

/**
 * The small menu beside the merge button: a merge that does not wait for the review that runs, and
 * one that waits for nothing. It stands in a `merge-split`, after the button.
 */
export const MergeNow = Html.component({
  name: "MergeNow",
  props: Schema.Struct({
    /** "Merge now", or "Merge all now". Null: no review runs. */
    label: Schema.NullOr(Schema.String),
    /** A person can force the merge here. */
    force: Schema.optional(Schema.Boolean),
    disabled: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: NowMessage,
  events: NowEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open }),
    Picked: ($, { way }) => $.evolve({ open: false }).emit(NowEvents.Picked({ way })),
  },
  view: (h, model) => {
    const { force = false, label } = h.props;

    const items: ReadonlyArray<{ readonly value: OtherWay; readonly label: string }> = [
      ...(label === null ? [] : [{ value: "now" as const, label }]),
      ...(force ? [{ value: "force" as const, label: FORCE }] : []),
    ];

    return Menu(h, {
      props: {
        open: model.open,
        items,
        disabled: h.props.disabled ?? false,
        align: "end",
        sideOffset: 6,
        collisionPadding: 8,
      },
      onEmit: {
        RequestedOpen: () => NowMessage.Toggled({ open: true }),
        RequestedClose: () => NowMessage.Toggled({ open: false }),
        Picked: ({ value }) => NowMessage.Picked({ way: value === "force" ? "force" : "now" }),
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
                    ? items.map((item) =>
                        menu
                          .item({ element: h.div, value: item.value })
                          .key(item.value)
                          .class("model-menu-row dropdown-row")
                          .attr("title", WAY_TITLES[item.value])
                          .children(h.span.class("model-menu-name").children(item.label)),
                      )
                    : null,
                ),
            ),
        ),
    });
  },
});

export const AFTER_REVIEW_TITLE =
  "It merges by itself when the review finds no serious problem and the checks pass";

const MergeMessage = UiSchema.TaggedEnum({
  Clicked: { what: Schema.Literals(["now", "verified", "out", "force"]) },
  /** A forced merge asks once more first. */
  Forcing: { on: Schema.Boolean },
  Saved: { error: Schema.NullOr(Schema.String) },
});

/** After a merge that did not work, the thread waits for the person, who can try it again. */
const canMerge = (threadId: string, state: ThreadState, held: Merges["held"]) =>
  state === "ReadyForReview" ||
  (state === "WaitingOnYou" && held.some((kept) => kept.threadId === threadId));

const pressLabel = (label: string, reviewing: boolean) =>
  reviewing ? `${label} when verified` : label;

/** The name that `MergeButton` has now. Null: nothing to press that merges. Undefined: not known yet. */
export const mergePress = (
  { id, state }: Pick<ThreadSummary, "id" | "state">,
  { held, queue }: Merges,
  label: string,
  reviewing: boolean | null,
) => {
  if (!canMerge(id, state, held) || queue.some((item) => item.threadId === id)) return null;

  return reviewing === null ? undefined : pressLabel(label, reviewing);
};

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
    /** Something holds the merge, and a person can force it (`forceProblem`). */
    force: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String), forcing: Schema.Boolean }),
  message: MergeMessage,
  queries: {
    merges: {
      query: GetMerges,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ error: null, forcing: false }),
    update: {
      Forcing: ($, { on }) => $.evolve({ error: null, forcing: on }),
      Clicked: ($, { what }) => {
        const threadId = ThreadId.make($.props.threadId);

        const answered = {
          onSuccess: () => MergeMessage.Saved({ error: null }),
          onFailure: (error: Error) => MergeMessage.Saved({ error: mergeFailure(error) }),
        };

        const next = $.evolve({ error: null, forcing: false });

        switch (what) {
          case "now":
            return next.run(LandThread.make({ threadId }).pipe(Command.match(answered)));
          case "force":
            return next.run(
              LandThread.make({ threadId, force: true }).pipe(Command.match(answered)),
            );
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
      const { force = false, label, reviewing, state, threadId, title } = h.props;
      const { held, queue } = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);
      const item = queue.find((queued) => queued.threadId === threadId);

      const isReady = canMerge(threadId, state, held);

      const chip = h.props.chip === true;
      const canPress = chip ? item === undefined && isReady : item !== undefined || isReady;

      // What went wrong stays, also when the merge goes on and there is nothing to press.
      if (!canPress && !force && model.error === null) return h.span.class("merge-none");

      const busy = h.isRunning(QueueMerge) || h.isRunning(LandThread);

      const act = (what: "now" | "verified" | "out", text: string, says: string, primary = false) =>
        h.button
          .class("button", primary && "button-primary")
          .attr("type", "button")
          .attr("title", says)
          .disabled(busy)
          .on("click", MergeMessage.Clicked({ what }))
          .children(h.span.class("button-name").children(text));

      if (force && model.forcing)
        return h.span.class("merge-force").children(
          h.span
            .class("merge-force-text")
            .attr("role", "alert")
            .children("Merge it as it is, without waiting for checks or reviews?"),
          h.button
            .class("button button-danger")
            .attr("type", "button")
            .disabled(busy)
            .on("click", MergeMessage.Clicked({ what: "force" }))
            .children(FORCE),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", MergeMessage.Forcing({ on: false }))
            .children("Cancel"),
        );

      // A change that merges already waits for no review.
      const canSkipReview = reviewing && (item === undefined || item.state === "waiting");

      const main =
        item !== undefined
          ? act("out", "Take out of the queue", "It stays open, and you can merge it later")
          : reviewing
            ? act("verified", pressLabel(label, true), AFTER_REVIEW_TITLE)
            : act("now", label, title, true);

      return h.span.class(chip ? "merge-chip" : "merge-ready").children(
        item === undefined || chip
          ? null
          : h.span.class("change-base").attr("role", "status").children(item.note),
        !canPress
          ? force
            ? h.button
                .class("button")
                .attr("type", "button")
                .attr("title", WAY_TITLES.force)
                .disabled(busy)
                .on("click", MergeMessage.Forcing({ on: true }))
                .children(FORCE)
            : null
          : canSkipReview || force
            ? h.span.class("merge-split").children(
                main,
                MergeNow(h, {
                  props: { label: canSkipReview ? `${label} now` : null, force, disabled: busy },
                  onEmit: {
                    Picked: ({ way }) =>
                      way === "force"
                        ? MergeMessage.Forcing({ on: true })
                        : MergeMessage.Clicked({ what: "now" }),
                  },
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
