import type { BackgroundTask } from "@farstep/contract/Thread";
import type { Html } from "effect/ui/html";
import { icon, type IconName, workingDots } from "../ui/Icons.ts";
import { stepsSummary } from "../ui/Steps.ts";
import { workingTime } from "./PendingChat.ts";

const ICONS: Record<BackgroundTask["kind"], IconName> = {
  command: "terminal",
  subagent: "fork",
  other: "clock",
};

const NAMES: Record<BackgroundTask["kind"], string> = {
  command: "Command",
  subagent: "Subagent",
  other: "Task",
};

/**
 * What the agent left running, over the message box: how much, and each one when opened. It stands
 * there also when the agent itself has stopped.
 */
export const backgroundChip = <Msg>(
  h: Html.H<Msg>,
  tasks: ReadonlyArray<BackgroundTask>,
  /** The names of the steps that the subagent of a call made. */
  stepsOf: (callId: string) => ReadonlyArray<string>,
) =>
  h.details
    .key("background")
    .class("background")
    .children(
      h.summary
        .class("pr-chip")
        .children(
          workingDots(h),
          h.span.children(`${tasks.length} in the background`),
          icon(h, "chevronUp", 14, 2),
        ),
      h.ul.class("background-list").children(
        tasks.map((task) => {
          const steps = task.callId === undefined ? [] : stepsOf(task.callId);

          return h.li
            .key(task.id)
            .class("background-task")
            .children(
              icon(h, ICONS[task.kind], 15, 2),
              h.div
                .class("background-text")
                .children(
                  h.span.class("background-title").children(task.title),
                  h.span
                    .class("background-about")
                    .children(
                      steps.length === 0
                        ? NAMES[task.kind]
                        : `${NAMES[task.kind]} · ${stepsSummary(steps)}`,
                    ),
                ),
              workingTime(h, task.startedAt),
            );
        }),
      ),
    );
