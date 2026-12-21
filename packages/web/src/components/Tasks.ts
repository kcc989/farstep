import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { icon, spinner } from "../ui/Icons.ts";
import type { Task } from "../ui/Tasks.ts";

const pad = (value: number) => String(value).padStart(2, "0");

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);

  return minutes < 60
    ? `${minutes}:${pad(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`;
};

const showTime = (element: HTMLSpanElement) => {
  element.textContent = clock(Date.now() - Number(element.dataset["since"]));
};

const markLabel: Record<Task["state"], string> = { done: "Done", working: "Now", waiting: "Later" };

/** Counts up from the time in `data-since`, without a new view each second. */
const Ticking = Mount.make("Ticking", {}, (element: HTMLSpanElement) =>
  Effect.gen(function* () {
    showTime(element);

    yield* Effect.acquireRelease(
      Effect.sync(() => globalThis.setInterval(showTime, 1000, element)),
      (timer) => Effect.sync(() => globalThis.clearInterval(timer)),
    );

    return yield* Effect.never.pipe(Effect.as(Component.noop));
  }),
);

/** The agent's tasks over the message box: the one it does now, and the list when opened. */
export const taskList = <Msg>(h: Html.H<Msg>, tasks: ReadonlyArray<Task>, since: number) => {
  const done = tasks.filter((task) => task.state === "done").length;

  const now =
    tasks.find((task) => task.state === "working") ??
    tasks.find((task) => task.state === "waiting");

  return h.details
    .key("tasks")
    .class("tasks")
    .children(
      h.summary
        .class("tasks-now")
        .children(
          spinner(h, 13),
          h.span.class("tasks-title").children(now?.title ?? "Finishing"),
          h.span.class("tasks-count").children(`${done} of ${tasks.length}`),
          h.span
            .key(String(since))
            .class("tasks-time")
            .attr("data-since", String(since))
            .onMount(Ticking()),
          icon(h, "chevronUp", 14, 2),
        ),
      h.ol.class("tasks-list").children(
        tasks.map((task, index) =>
          h.li
            .key(String(index))
            .class("task", `task-${task.state}`)
            .children(
              h.span
                .class("task-mark")
                .attr("role", "img")
                .attr("aria-label", markLabel[task.state])
                .children(task.state === "done" ? icon(h, "check", 12, 2.4) : null),
              h.span.children(task.title),
            ),
        ),
      ),
    );
};
