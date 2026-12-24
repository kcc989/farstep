import type * as Schema from "effect/Schema";
import { toolsFor } from "../../packages/server/src/lib/ProjectMcp.ts";
import { noteProblem, ROUTE_LIMIT } from "../../packages/server/src/lib/Routing.ts";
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
  /** The thread answers it in the project chat. */
  readonly question?: boolean;
}

export type Kind = "orchestrator" | "worker";

export const toolsOf = (kind: Kind) => toolsFor({ threadId: "thr_self", kind });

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

/** What the eval's caller is: `words` is the owner's message, empty when a thread wrote it. */
export interface Caller {
  readonly kind: Kind;
  readonly words: string;
}

/** Whether Farstep ends the turn after this call (lib/EndTurn.ts): what comes later is lost. */
export const isLast = (args: Schema.JsonObject, { handoff }: Answer) =>
  args["last"] === true && handoff !== null;

/** Answer one call. `before` holds the handoffs of this turn so far. */
export const answer = (
  caller: Caller,
  name: string,
  args: Schema.JsonObject,
  before: ReadonlyArray<Handoff>,
): Answer => {
  const text = (key: string) => String(args[key] ?? "").trim();

  /** What the other thread gets, or why the call fails. */
  const handed = (older: string) => {
    if (caller.kind === "worker")
      return text(older) === "" ? failed(`Give ${older}.`) : text(older);

    const problem = noteProblem(text("note"), caller.words !== "");

    return problem === null ? `${caller.words}\n${text("note")}`.trim() : failed(problem);
  };

  const take = (handoff: Handoff, reply: string) => {
    if (before.some((item) => same(item, handoff))) return said(reply);

    return before.length >= ROUTE_LIMIT
      ? failed(`one message may start or continue ${ROUTE_LIMIT} threads, which is the limit.`)
      : said(reply, handoff);
  };

  if (name === "thread_start") {
    const title = text("title");

    if (title === "") return failed("Give a title.");

    const task = handed("task");

    if (task instanceof Object) return task;

    return take(
      { tool: name, to: null, title, text: task },
      `Started the thread "${title}" (id thr_new${before.length + 1}). It works on its own and reports to the project chat.`,
    );
  }

  if (name === "thread_message") {
    const to = text("to");

    if (to === "") return failed("Give to.");

    const message = handed("text");

    if (message instanceof Object) return message;

    const question = caller.kind === "orchestrator" && args["question"] === true;

    if (question && THREADS.some((thread) => thread.id === to && thread.state === "Resolved"))
      return failed("Not sent: the thread is resolved. Answer the owner yourself.");

    return THREADS.some((thread) => thread.id === to) ||
      (caller.kind === "worker" && to === "project")
      ? take({ tool: name, to, title: "", text: message, question }, "Sent.")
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

  if (name === "work_report") return said("The report is saved.");

  if (name === "thread_update") return said("Done.");

  return name === "issue_list" ? said("No issues.") : failed("This tool does not answer now.");
};
