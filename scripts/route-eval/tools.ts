import type * as Schema from "effect/Schema";
import { toolsFor } from "../../packages/server/src/lib/ProjectMcp.ts";
import { forwardedText, noteProblem, ROUTE_LIMIT } from "../../packages/server/src/lib/Routing.ts";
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
  /** The owner's message, which each thread gets whole. Empty when no person wrote it. */
  readonly words: string;
  /** What the caller wrote itself: the project chat's note, or a worker's task or message. */
  readonly note: string;
  /** What the thread's agent reads: the two above, as the server joins them. */
  readonly text: string;
  /** The thread answers it in the project chat. */
  readonly question: boolean;
}

/** A call that changed the state or the title of a thread, and gave it no message. */
export interface Control {
  readonly to: string;
  readonly action: "stop" | "resolve" | "reopen" | "rename";
}

export type Kind = "orchestrator" | "worker";

export const toolsOf = (kind: Kind) => toolsFor({ threadId: "thr_self", kind });

export interface Answer {
  readonly text: string;
  readonly isError: boolean;
  readonly handoff: Handoff | null;
  /** What it changed. A stop of a thread that does no work changes nothing. */
  readonly controls: ReadonlyArray<Control>;
}

/** One call of a turn with its answer. */
export interface Call extends Answer {
  readonly name: string;
  readonly args: Schema.JsonObject;
}

const said = (text: string, handoff: Handoff | null = null): Answer => ({
  text,
  isError: false,
  handoff,
  controls: [],
});

const failed = (text: string): Answer => ({ text, isError: true, handoff: null, controls: [] });

const same = (left: Handoff, right: Handoff) =>
  left.to === right.to && left.title === right.title && left.note === right.note;

/** What the eval's caller is: `words` is the owner's message, empty when a thread wrote it. */
export interface Caller {
  readonly kind: Kind;
  readonly words: string;
}

type State = (typeof THREADS)[number]["state"];

/** What each action does to a thread, in the words of the server. */
const ACTIONS = [
  {
    action: "stop",
    done: "stopped",
    changes: (state: State) => state === "Working" || state === "WaitingOnYou",
    already: "it does no work now",
  },
  {
    action: "resolve",
    done: "resolved",
    changes: (state: State) => state !== "Resolved",
    already: "it is resolved already",
  },
  {
    action: "reopen",
    done: "open again",
    changes: (state: State) => state === "Resolved",
    already: "it is open already",
  },
] as const;

/** `thread_update`, answered as the server does (updateThread in lib/ProjectMcp.ts). */
const updated = (id: string, wanted: string, title: string): Answer => {
  const thread = THREADS.find((item) => item.id === id);
  const act = ACTIONS.find(({ action }) => action === wanted);

  if (thread === undefined) return failed(`This project has no worker thread with the id ${id}.`);

  if (wanted !== "" && act === undefined)
    return failed("The arguments do not match the tool's schema.");

  if (act === undefined && title === "") return failed("Give an action or a title.");

  const changes = act?.changes(thread.state) === true;
  const renamed = title === "" ? [] : [`The thread "${thread.title}" is now "${title}".`];
  const name = title === "" ? thread.title : title;

  const acted =
    act === undefined
      ? []
      : [
          changes
            ? `The thread "${name}" is ${act.done}.`
            : `Nothing to ${act.action}: ${act.already}.`,
        ];

  return {
    ...said([...renamed, ...acted].join(" ")),
    controls: [
      ...(title === "" ? [] : [{ to: id, action: "rename" as const }]),
      ...(act !== undefined && changes ? [{ to: id, action: act.action }] : []),
    ],
  };
};

/** Answer one call. `before` holds the handoffs of this turn so far. */
export const answer = (
  caller: Caller,
  name: string,
  args: Schema.JsonObject,
  before: ReadonlyArray<Handoff>,
): Answer => {
  const text = (key: string) => String(args[key] ?? "").trim();

  /** What the other thread gets, or why the call fails. */
  const handed = (older: string, question = false) => {
    const { words } = caller;

    if (caller.kind === "worker") {
      const own = text(older);

      return own === "" ? failed(`Give ${older}.`) : { words, note: own, text: own, question };
    }

    const note = text("note");
    const problem = noteProblem(note, words !== "");

    return problem === null
      ? {
          words,
          note,
          text: words === "" ? note : forwardedText(words, { note, question }),
          question,
        }
      : failed(problem);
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

    if ("isError" in task) return task;

    return take(
      { tool: name, to: null, title, ...task },
      `Started the thread "${title}" (id thr_new${before.length + 1}). It works on its own and reports to the project chat.`,
    );
  }

  if (name === "thread_message") {
    const to = text("to");

    if (to === "") return failed("Give to.");

    const question = caller.kind === "orchestrator" && args["question"] === true;
    const message = handed("text", question);

    if ("isError" in message) return message;

    if (question && THREADS.some((thread) => thread.id === to && thread.state === "Resolved"))
      return failed("Not sent: the thread is resolved. Answer the owner yourself.");

    return THREADS.some((thread) => thread.id === to) ||
      (caller.kind === "worker" && to === "project")
      ? take(
          { tool: name, to, title: "", ...message },
          question ? "Sent. The thread answers in this chat itself." : "Sent.",
        )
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

  if (name === "thread_update") return updated(text("threadId"), text("action"), text("title"));

  return name === "issue_list" ? said("No issues.") : failed("This tool does not answer now.");
};
