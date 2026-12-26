import type * as Schema from "effect/Schema";
import {
  goesOn,
  QUIET_TOOL,
  ROW_SHOWS_MESSAGE,
  ROW_SHOWS_START,
  toolsFor,
} from "../../packages/server/src/lib/ProjectMcp.ts";
import {
  forwardedText,
  noteProblem,
  routeLimit,
  routesFull,
  threadPage,
} from "../../packages/server/src/lib/Routing.ts";
import { THREADS, type ThreadFixture } from "./cases.ts";
import { type MergeCall, type Merges, mergeTool } from "./merging.ts";
import { ThreadId } from "@farstep/contract/Ids";

/**
 * The project chat's own tools, as the server defines them, over the fixed threads of the
 * eval. A call changes nothing: it is written down, and answered as the server answers.
 */

/** A call that started or continued a thread. */
export interface Handoff {
  readonly tool: "start_thread" | "message_thread";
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
  /** False: a stopped thread goes on with a message that waited there. */
  readonly lasts: boolean;
}

/** How a worker asks the owner. */
export const ASK_TOOL = "ask_owner";

export type Kind = "orchestrator" | "worker";

/** The threads of the eval as the server knows them. A later one is newer. */
export const summariesOf = (threads: ReadonlyArray<ThreadFixture>) =>
  threads.map(({ id, prUrl, report, state, title }, index) => ({
    id: ThreadId.make(id),
    title,
    state,
    prUrl,
    branch: null,
    updatedAt: index,
    report:
      report === null
        ? null
        : {
            outcome: "done" as const,
            summary: report,
            prUrl: null,
            branch: null,
            testsPassed: null,
            testsFailed: null,
            failureCause: null,
          },
  }));

export const toolsOf = (kind: Kind) => toolsFor({ threadId: "thr_self", kind });

export interface Answer {
  readonly text: string;
  readonly isError: boolean;
  readonly handoff: Handoff | null;
  /** What it changed. A stop of a thread that does no work changes nothing. */
  readonly controls: ReadonlyArray<Control>;
  /** What it asked of the merge tools. */
  readonly merging?: MergeCall | null;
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
  /** The messages that wait in a thread, by its id. Each stop starts the next one. */
  readonly waiting?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
  /** A thread that takes no question now. */
  readonly busy?: string | undefined;
  /** What `thread_read` shows of a thread's messages, by its id. */
  readonly said?: Readonly<Record<string, string>> | undefined;
  /** What a tool answers that is not played here, by its name. */
  readonly answers?: Readonly<Record<string, string>> | undefined;
  /** Threads of this case beside the fixed ones. */
  readonly threads?: ReadonlyArray<ThreadFixture> | undefined;
  /** What the owner's words allow about merges. Missing: the merge tools do not answer. */
  readonly merges?: Merges | undefined;
  /** The worker's own thread. */
  readonly self?: string | undefined;
}

const threadsOf = ({ threads = [] }: Caller) => [...THREADS, ...threads];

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
const updated = (
  threads: ReadonlyArray<ThreadFixture>,
  id: string,
  wanted: string,
  title: string,
  waiting: ReadonlyArray<string>,
): Answer => {
  const thread = threads.find((item) => item.id === id);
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
            ? `The thread "${name}" is ${act.done}.${act.action === "stop" ? goesOn(waiting) : ""}`
            : `Nothing to ${act.action}: ${act.already}.`,
        ];

  return {
    ...said([...renamed, ...acted].join(" ")),
    controls: [
      ...(title === "" ? [] : [{ to: id, action: "rename" as const, lasts: true }]),
      ...(act !== undefined && changes
        ? [
            {
              to: id,
              action: act.action,
              lasts: act.action !== "stop" || waiting.length === 0,
            },
          ]
        : []),
    ],
  };
};

/** Answer one call. `earlier` holds the calls of this turn so far. */
export const answer = (
  caller: Caller,
  name: string,
  args: Schema.JsonObject,
  earlier: ReadonlyArray<Answer>,
): Answer => {
  const threads = threadsOf(caller);
  const text = (key: string) => String(args[key] ?? "").trim();
  const before = earlier.flatMap(({ handoff }) => (handoff === null ? [] : [handoff]));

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

    const limit = routeLimit(caller.words !== "");

    return before.length >= limit ? failed(routesFull(limit)) : said(reply, handoff);
  };

  if (caller.merges !== undefined) {
    const reply = mergeTool(
      caller.merges,
      threads,
      { message: caller.words, self: caller.self },
      name,
      args,
      Date.now(),
    );

    if (reply !== null) return { ...reply, handoff: null, controls: [] };
  }

  if (name === "start_thread") {
    const title = text("title");

    if (title === "") return failed("Give a title.");

    const task = handed("task");

    if ("isError" in task) return task;

    return take(
      { tool: name, to: null, title, ...task },
      `Started the thread "${title}" (id thr_new${before.length + 1}). ${caller.kind === "orchestrator" ? ROW_SHOWS_START : "It works on its own and reports to the project chat."}`,
    );
  }

  if (name === "message_thread") {
    const to = text("to");

    if (to === "") return failed("Give to.");

    const question = caller.kind === "orchestrator" && args["question"] === true;
    const message = handed("text", question);

    if ("isError" in message) return message;

    if (question && threads.some((thread) => thread.id === to && thread.state === "Resolved"))
      return failed("Not sent: the thread is resolved. Answer the owner yourself.");

    if (question && caller.busy === to)
      return failed(
        "Not sent: the thread cannot read a message before its present step or turn ends. Answer the owner yourself, from its report and thread_read",
      );

    return threads.some((thread) => thread.id === to) ||
      (caller.kind === "worker" && to === "project")
      ? take(
          { tool: name, to, title: "", ...message },
          question
            ? "Sent. The thread answers in this chat itself."
            : caller.kind === "orchestrator"
              ? `Sent. ${ROW_SHOWS_MESSAGE}`
              : "Sent.",
        )
      : failed(`Not sent: no worker thread has the id ${to}`);
  }

  if (name === "thread_list")
    return said(threadPage(summariesOf(threads), text("query"), Number(args["page"] ?? 1)));

  if (name === "thread_read") {
    const thread = threads.find((item) => item.id === text("threadId"));

    return thread === undefined
      ? failed("This project has no thread with that id.")
      : said(
          `${thread.id} "${thread.title}"\nState: ${thread.state}\n${thread.report ?? "No report yet."}\n\nMessages, newest last:\n\n${caller.said?.[thread.id] ?? "(none)"}`,
        );
  }

  if (name === "work_report") return said("The report is saved.");

  if (name === "thread_update") {
    const id = text("threadId");

    const stops = earlier
      .flatMap(({ controls }) => controls)
      .filter((control) => control.to === id && control.action === "stop").length;

    return updated(
      threads,
      id,
      text("action"),
      text("title"),
      (caller.waiting?.[id] ?? []).slice(stops),
    );
  }

  if (name === ASK_TOOL)
    return said(
      "The owner sees the question. End your turn; the answer comes as your next message.",
    );

  if (name === QUIET_TOOL) return said("The owner sees nothing of this turn.");

  const fixed = caller.answers?.[name];

  if (fixed !== undefined) return said(fixed);

  return name === "issue_list" ? said("No issues.") : failed("This tool does not answer now.");
};
