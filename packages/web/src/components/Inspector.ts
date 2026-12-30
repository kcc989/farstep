import type { ContextPart, ModelCall, PromptSection, RunCalls } from "@farstep/contract/Inspect";
import { ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { InspectThread } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { duration, modelName, money, tokenCount } from "../ui/View.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

const Message = UiSchema.TaggedEnum({ ClickedOlder: {} });

type H = Html.H<typeof Message.Type>;

/** The mark of a number that the provider did not give. It is never shown as zero. */
const MISSING = "Not reported";

/** Runs on the page before "Show older runs". */
const SHOWN = 5;

const timeOf = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const secondsOf = (ms: number) => (ms < 9950 ? `${(ms / 1000).toFixed(1)}s` : duration(ms));

const tokens = (value: number | null) => (value === null ? MISSING : value.toLocaleString());

const inputOf = (call: ModelCall) =>
  call.inputTokens === null
    ? null
    : call.inputTokens + (call.cacheReadTokens ?? 0) + (call.cacheWriteTokens ?? 0);

/** `mcp__server__tool` as people know it. */
const toolName = (name: string) => name.replace(/^mcp__(.+?)__/, "$1: ");

/** What the call did: the tools that it asked for, or the answer. */
const didOf = (call: ModelCall, working: boolean) => {
  if (call.tools.length > 0) return call.tools.map(({ name }) => toolName(name)).join(", ");

  if (call.endedAt !== null) return "Answer";

  return working ? "Working" : "Stopped";
};

const fact = (h: H, key: string, value: string) =>
  h.div.key(key).class("run-fact").children(h.dt.children(key), h.dd.children(value));

const heading = (h: H, text: string, note: string | null = null) =>
  h.div
    .class("inspect-head")
    .children(
      h.h2.class("setting-title").children(text),
      note === null ? null : h.p.class("inspect-note").children(note),
    );

const share = (value: number, of: number) => (of <= 0 ? 0 : Math.min(100, (value / of) * 100));

const partRow = (h: H, part: ContextPart, most: number) => {
  const line = [
    h.span.class("inspect-name").children(part.name),
    h.span
      .class("inspect-bar")
      .attr("aria-hidden", "true")
      .children(h.span.class("inspect-fill").attr("style", `width: ${share(part.tokens, most)}%`)),
    h.span.class("inspect-number").children(tokenCount(part.tokens)),
  ];

  return part.items.length === 0
    ? h.div
        .key(part.name)
        .class("inspect-part")
        .children(h.div.class("inspect-row").children(line, h.span.class("inspect-no-arrow")))
    : h.details
        .key(part.name)
        .class("inspect-part")
        .children(
          h.summary.class("inspect-row").children(line, icon(h, "chevronRight", 12, 2.4)),
          h.div.class("inspect-items").children(
            part.items.map((item) =>
              h.div
                .key(item.name)
                .class("inspect-item")
                .children(
                  h.span.class("inspect-name").children(toolName(item.name)),
                  h.span.class("inspect-number").children(tokenCount(item.tokens)),
                ),
            ),
          ),
        );
};

/** Where the call stands in its run. With no start there is only its end. */
const barOf = (h: H, call: ModelCall, run: RunCalls, end: number) => {
  const whole = Math.max(1, end - run.startedAt);
  const from = call.startedAt ?? call.endedAt;
  const to = call.endedAt ?? (run.endedAt === null ? end : call.startedAt);

  if (from === null || to === null) return null;

  const left = share(Math.max(0, from - run.startedAt), whole);

  return h.span
    .class("inspect-fill", call.startedAt === null && "inspect-point")
    .attr("style", `left: ${left}%; width: ${Math.min(100 - left, share(to - from, whole))}%`);
};

const callRow = (h: H, call: ModelCall, run: RunCalls, end: number) => {
  const input = inputOf(call);

  const took =
    call.startedAt === null || call.endedAt === null ? null : call.endedAt - call.startedAt;

  return h.details
    .key(call.id)
    .class("inspect-part")
    .children(
      h.summary.class("inspect-row inspect-call").children(
        h.span
          .class("inspect-name")
          .children(
            call.agent === undefined ? null : h.span.class("inspect-agent").children(call.agent),
            didOf(call, run.endedAt === null),
          ),
        h.span
          .class("inspect-bar")
          .attr("aria-hidden", "true")
          .children(barOf(h, call, run, end)),
        h.span.class("inspect-number").children(took === null ? "–" : secondsOf(took)),
        h.span
          .class("inspect-number inspect-in")
          .children(input === null ? "–" : `${tokenCount(input)} in`),
        h.span
          .class("inspect-number inspect-out")
          .children(call.outputTokens === null ? "–" : `${tokenCount(call.outputTokens)} out`),
        // A provider that gives no cost of a call has no column for it.
        run.calls.some(({ costUsd }) => costUsd !== null)
          ? h.span
              .class("inspect-number")
              .children(call.costUsd === null ? "–" : money(call.costUsd))
          : null,
        icon(h, "chevronRight", 12, 2.4),
      ),
      h.dl
        .class("run-facts inspect-facts")
        .children(
          fact(h, "Model", call.model === null ? MISSING : modelName(call.model)),
          fact(h, "Time", took === null ? MISSING : secondsOf(took)),
          fact(h, "Cost", call.costUsd === null ? MISSING : money(call.costUsd)),
          fact(h, "New input tokens", tokens(call.inputTokens)),
          fact(h, "Read from cache", tokens(call.cacheReadTokens)),
          fact(h, "Written to cache", tokens(call.cacheWriteTokens)),
          fact(h, "Output tokens", tokens(call.outputTokens)),
        ),
    );
};

const runBlock = (h: H, run: RunCalls, newest: boolean, now: number) => {
  const end = run.endedAt ?? now;

  return h.details
    .key(run.id)
    .class("run")
    .attr("open", newest ? "" : undefined)
    .children(
      h.summary
        .class("run-row")
        .children(
          h.div
            .class("run-main")
            .children(
              h.div
                .class("run-title")
                .children(
                  h.span.class("run-prompt").children(run.prompt === "" ? "No text" : run.prompt),
                ),
              h.div
                .class("run-meta")
                .children(
                  [
                    timeOf(run.startedAt),
                    run.endedAt === null ? "Working" : duration(end - run.startedAt),
                    plural(run.calls.length + run.dropped, "model call"),
                  ].join(" · "),
                ),
            ),
          h.span
            .class("run-cost")
            .children(
              run.costUsd !== null
                ? money(run.costUsd)
                : run.endedAt === null
                  ? ""
                  : "No cost reported",
            ),
          icon(h, "chevronRight", 12, 2.4),
        ),
      h.div.class("inspect-list").children(
        run.dropped === 0
          ? null
          : h.p
              .class("inspect-note")
              .children(`The first ${plural(run.dropped, "call")} of this run are not kept.`),
        run.calls.map((call) => callRow(h, call, run, end)),
      ),
    );
};

const CHANGE: Record<NonNullable<PromptSection["change"]>, string> = {
  changed: "Changed later",
  added: "Added later",
  removed: "Removed later",
};

/** The section's own heading, or its key: the first one has none. */
const titleOf = ({ key, text }: PromptSection) => {
  const title = /^#+ (.+)$/m.exec(text.split("\n", 1)[0] ?? "")?.[1];

  return title ?? `${key.charAt(0).toUpperCase()}${key.slice(1).replaceAll("-", " ")}`;
};

const sectionRow = (h: H, section: PromptSection) =>
  h.details
    .key(`${section.key}-${section.change ?? ""}`)
    .class("inspect-part")
    .children(
      h.summary
        .class("inspect-row")
        .children(
          h.span.class("inspect-name").children(titleOf(section)),
          section.change === undefined
            ? null
            : h.span.class("inspect-change").children(CHANGE[section.change]),
          h.span.class("inspect-number").children(tokenCount(section.tokens)),
          icon(h, "chevronRight", 12, 2.4),
        ),
      h.pre.class("inspect-text").attr("tabindex", "0").children(section.text),
    );

/**
 * The tab of a thread that shows what its model gets: how full the context is and with what, each
 * model call with its time and tokens, and the prompt.
 */
export const Inspector = Html.component({
  name: "Inspector",
  props: Schema.Struct({ threadId: Schema.String }),
  model: Schema.Struct({ older: Schema.Boolean }),
  message: Message,
  queries: {
    inspection: {
      query: InspectThread,
      args: ({ props }) => ({ threadId: ThreadId.make(props.threadId) }),
    },
  },
})
  .make({
    init: () => ({ older: false }),
    update: { ClickedOlder: ($) => $.evolve({ older: true }) },
    view: (h, model) =>
      h.div.class("thread-main thread-pulls").children(
        h.div.class("pulls-column inspect").children(
          AsyncResult.match(lastGood(h.queries.inspection), {
            onInitial: () => h.p.class("inspect-note").children("Loading"),
            onFailure: (failure) => loadFailed(h, failure, "This session did not load"),
            onSuccess: ({ value: { context, prompt, runs } }) => {
              const { parts, usedTokens, windowTokens } = context;
              const most = parts[0]?.tokens ?? 0;
              const shown = model.older ? runs : runs.slice(0, SHOWN);
              const now = Date.now();

              return [
                h.section
                  .key("context")
                  .class("inspect-section")
                  .children(
                    heading(h, "Context", parts.length === 0 ? null : context.note),
                    h.p
                      .class("inspect-total")
                      .children(
                        usedTokens === null
                          ? "Not known yet"
                          : windowTokens === null
                            ? `${tokenCount(usedTokens)} tokens`
                            : `${tokenCount(usedTokens)} of ${tokenCount(windowTokens)} tokens`,
                      ),
                    usedTokens === null || windowTokens === null
                      ? null
                      : h.div
                          .class("plan-meter")
                          .attr("aria-hidden", "true")
                          .children(
                            h.div
                              .class("plan-meter-fill context")
                              .attr("style", `width: ${share(usedTokens, windowTokens)}%`),
                          ),
                    parts.length === 0
                      ? null
                      : h.div
                          .class("inspect-list")
                          .children(parts.map((part) => partRow(h, part, most))),
                  ),
                h.section
                  .key("calls")
                  .class("inspect-section")
                  .children(
                    heading(
                      h,
                      "Model calls",
                      "A bar is the time of one call in its run. Tools work in the gaps.",
                    ),
                    runs.length === 0
                      ? h.p
                          .class("inspect-note")
                          .children("No calls yet. Runs from before this view have no list.")
                      : h.div
                          .class("runs")
                          .children(shown.map((run, index) => runBlock(h, run, index === 0, now))),
                    shown.length === runs.length
                      ? null
                      : h.button
                          .class("button button-quiet runs-more")
                          .attr("type", "button")
                          .on("click", Message.ClickedOlder())
                          .children("Show older runs"),
                  ),
                h.section
                  .key("prompt")
                  .class("inspect-section")
                  .children(
                    heading(
                      h,
                      "Prompt",
                      prompt.sent
                        ? "What Farstep told the agent. The sizes are estimates."
                        : "What Farstep tells the agent with the next message. The sizes are estimates.",
                    ),
                    prompt.unseen === null
                      ? null
                      : h.p.class("inspect-note").children(prompt.unseen),
                    h.div
                      .class("inspect-list")
                      .children(prompt.sections.map((section) => sectionRow(h, section))),
                  ),
              ];
            },
          }),
        ),
      ),
  })
  .pipe(Component.provide([InspectThread.layer]));
