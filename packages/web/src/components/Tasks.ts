import type { Html } from "effect/ui/html";
import { Ticking } from "../client/Ticking.ts";
import { icon, workingDots } from "../ui/Icons.ts";
import type { Task } from "../ui/Tasks.ts";

const markLabel: Record<Task["state"], string> = { done: "Done", working: "Now", waiting: "Later" };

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
      h.summary.class("tasks-now").children(
        workingDots(h),
        h.span.class("tasks-title").children(now?.title ?? "Finishing"),
        h.span.class("tasks-count").children(`${done} of ${tasks.length}`),
        h.span
          .key(String(since))
          .class("tasks-time")
          .attr("data-since", String(since))
          .onMount(Ticking({ words: false })),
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
