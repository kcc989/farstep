import type * as Schema from "effect/Schema";
import { toolsFor } from "../../packages/server/src/lib/ProjectMcp.ts";
import { ROUTE_LIMIT } from "../../packages/server/src/lib/Routing.ts";
import { THREADS } from "./cases.ts";

/**
 * The project chat's own tools, as the server defines them, over the fixed threads of the
 * eval. A call changes nothing: it is written down, and answered as the server answers.
 */

/** A call that started or continued a thread. */
export interface Handoff {
  readonly tool: "thread_start" | "thread_message";
  readonly to: string | null;
  readonly title: string;
  readonly text: string;
}

export const TOOLS = toolsFor({ threadId: "thr_chat", kind: "orchestrator" });

export interface Answer {
  readonly text: string;
  readonly isError: boolean;
  readonly handoff: Handoff | null;
}

const said = (text: string, handoff: Handoff | null = null): Answer => ({
  text,
  isError: false,
  handoff,
});

const failed = (text: string): Answer => ({ text, isError: true, handoff: null });

const same = (left: Handoff, right: Handoff) =>
  left.to === right.to && left.title === right.title && left.text === right.text;

/** Answer one call. `before` holds the handoffs of this turn so far. */
export const answer = (
  name: string,
  args: Schema.JsonObject,
  before: ReadonlyArray<Handoff>,
): Answer => {
  const text = (key: string) => String(args[key] ?? "").trim();

  const take = (handoff: Handoff, reply: string) => {
    if (before.some((item) => same(item, handoff))) return said(reply);

    return before.length >= ROUTE_LIMIT
      ? failed(`one message may start or continue ${ROUTE_LIMIT} threads, which is the limit.`)
      : said(reply, handoff);
  };

  if (name === "thread_start") {
    const title = text("title");

    if (title === "" || text("task") === "") return failed("Give a title and a task.");

    return take(
      { tool: name, to: null, title, text: text("task") },
      `Started the thread "${title}" (id thr_new${before.length + 1}). It works on its own and reports to the project chat.`,
    );
  }

  if (name === "thread_message") {
    const to = text("to");

    if (to === "" || text("text") === "") return failed("Give to and text.");

    return THREADS.some((thread) => thread.id === to)
      ? take({ tool: name, to, title: "", text: text("text") }, "Sent.")
      : failed(`Not sent: no worker thread has the id ${to}`);
  }

  if (name === "thread_list")
    return said(
      THREADS.map((thread) => `- ${thread.id} "${thread.title}" [${thread.state}]`).join("\n"),
    );

  if (name === "thread_read") {
    const thread = THREADS.find((item) => item.id === text("threadId"));

    return thread === undefined
      ? failed("This project has no thread with that id.")
      : said(
          `${thread.id} "${thread.title}"\nState: ${thread.state}\n${thread.report ?? "No report yet."}`,
        );
  }

  return name === "issue_list" ? said("No issues.") : failed("This tool does not answer now.");
};
