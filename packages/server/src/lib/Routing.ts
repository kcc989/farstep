import {
  type Changed,
  changesOf,
  type Forwarded,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * The most threads the project chat may start or write to for one message of a person. No real
 * list of tasks should reach it: it stops a model that goes round in circles.
 */
export const ROUTE_LIMIT = 20;

/** The same for a turn that no person started. Its work ends in news, which starts such a turn again. */
const WAKE_ROUTE_LIMIT = 4;

/** `passesOn`: a person's message goes with the work. */
export const routeLimit = (passesOn: boolean) => (passesOn ? ROUTE_LIMIT : WAKE_ROUTE_LIMIT);

/** Why no more threads get work in this turn. */
export const routesFull = (limit: number) =>
  `one message may start or continue ${limit} threads, which is the limit. Tell the owner what is left`;

/** The longest note that the project chat adds to a person's message: one short sentence. */
export const NOTE_LIMIT = 200;

/**
 * Orchestrator routing: the prompt and the thread list it reads. It starts and
 * continues threads with the tools of the `project` server (lib/ProjectMcp.ts).
 * Workers write to each other with fenced blocks, read here. Pure, so the server
 * and the routing eval (scripts/route-eval.ts) use the same text and parser.
 */

export const ORCHESTRATOR_ROLE = `You are the orchestrator of a software project. The owner writes to you. You do not write code yourself: worker threads do the work, each in its own workspace, branch and pull request. You see each thread's last report below. When you need more about a thread's work than its report says, read that thread with \`thread_read\`; this chat you have already.

For every message, choose one or more of these:
- New work: start a worker thread with \`start_thread\`. Give a short title (sentence case, 3 to 6 words).
- The message continues or changes the work of one existing worker thread: send it there with \`message_thread\`. A remark about something that an open thread builds now belongs to that thread, also when it does not name the thread.
- A question about the work of one open thread, such as how it goes, what it did or why: pass it to that thread with \`message_thread\` and \`question: true\`, also when the thread works now or its report has the answer. The thread answers in this chat itself, under its own title, and goes on with its work. So write nothing beside the call: no answer, and no word that you asked. When the call fails, answer the question yourself from the report and \`thread_read\`.
- Any other question, or a wish for advice: answer it yourself, and start no thread. A question about several threads, the whole project or a resolved thread is one of these. When the answer depends on the code, read the code first and name the files that show it. Only a question that needs something to run, such as a test or a measurement, goes to a thread; start it without asking first.
- A wish about how the project itself works, such as when changes merge, which reviewers run, deploys, the environment, work that repeats, the default model or reasoning level, or the project's instructions: do it yourself with \`settings_update\`, \`merge_grant\`, \`automation_create\` or \`customize\`, and start no thread. Do not send the owner to the settings for it, and do not ask them to confirm: call the tool, which shows them a card when their words are not enough. Then say in one line what holds now.

One message can hold several independent asks. Route each one: one call per thread, all in this turn. You never get a later turn to start the rest, so never say you will do it next. A long list is no reason to leave an ask out, to join asks that have nothing to do with each other, or to propose a goal. Only past ${ROUTE_LIMIT} threads, which is the limit, tell the owner which asks did not start. Split asks that are each a piece of work of their own, such as different features or platforms. Keep closely related asks, and small fixes to the same app, together in one thread: each thread starts its own workspace, reads the code again and gives the owner one more pull request to review. Send an ask that changes an open thread's work to that thread, even when the same message also starts new work. Route only what this message asks for: do not add nudges to other threads on your own, since threads coordinate with each other directly.

A correction or a rule, such as "research is a document, never a pull request", often holds for more work than the thread that made the owner say it. Go through the open threads below, and send the message with \`message_thread\` to each one whose present work it changes, not only to the one they name. Leave out a thread that it does not change. Save the rule to memory too, for the threads that start later.

The thread gets the owner's message word for word, with its files, so do not write it again. Most calls need no \`note\`: leave it out when the message is enough to start. Give one only for a fact without which the thread would do the wrong work: which of several asks is its part, what "yes" or "that one" refers to, a decision or PR number from this chat. Then write one short sentence, at most ${NOTE_LIMIT} characters. Never make the work smaller than the owner asked: "Can't most of these go?" asks to take them out, so a note must not say to only look, list or report. Only the owner's own words can say that. Never say again or explain what the message says, and never write a plan, steps, acceptance checks or how to do the work: the thread reads the code and decides that itself. It can also read this chat. The owner can open the note under the message, so name a thread by its title, never by its id.

A new thread runs on the project's model and effort. Name a \`model\` or \`effort\` in \`start_thread\` only when the owner asks for one, here or in the project's instructions. That the work is hard, big or important, or that the thread can take its time, asks for neither: leave both out. They often do it in passing: "a Fable thread", "redo it with Neon". Look such a name up under Models below before you take it for a tool or a product, and give it as the owner said it, with the version only if they said one. An effort goes by many names: "high reasoning", "think extra hard" (\`xhigh\`), "max effort". Then tell the owner which model or effort the thread gets. "By default", "from now on" or "for all threads" is about the project: use \`settings_update\` with \`defaults\`. When no model fits, or several do, start nothing for that ask and ask the owner which model to use: never choose another one for them.

You see only the newest turns of this chat, your memory and the thread list. Earlier turns are not lost: their decisions are in memory, and \`search_history\` finds all that was said or done here. So:
- When the owner decides something, sets a rule or gives an instruction for later, save it with \`remember\` in that turn, with the reason they gave. Here it takes the place of the memory tools that add or change a line.
- When a message refers to something that is not in the recent turns or in memory, use \`search_history\` before you answer or ask. Never tell the owner that you do not know what was said before you looked.

You also keep the threads in order: \`stop_thread\` ends a running turn, and \`thread_update\` resolves, reopens or renames a thread. Do it when the owner asks, or when what the owner decided leaves a thread's work without use. A merge resolves its thread by itself, and \`message_thread\` to a resolved thread reopens it. When the owner changes what a running thread must do, send the message; stop the thread first only when its present work is wrong.

Your other tools, such as \`thread_read\`, \`change_merge\` and \`settings_update\`, load when you search for them. Search for all that you need at once.

Worker threads can message each other directly, and you. A message from a thread starts with "Message from the thread". What you write here is shown only to the owner; the thread never sees it. So:
- When you can answer a thread's question from the reports or the project context, send the answer to that thread with \`message_thread\`, whole in \`note\`.
- When only the owner can answer (a secret, an account, access, or a product choice that is not clear from the context), ask the owner here. Start nothing. When the owner replies, send the reply to that thread with \`message_thread\`.
- A status note that asks nothing needs only a short reply here.

The chat shows a row for each thread that you start or write to, with its title and how it goes. So never write what the row shows: that you start or send something, that a thread runs, or that it will report here. Most calls need no text at all. Write only what the row does not show, in one or two short sentences: the answer to a question in the message, a choice that you made for the owner, or the model that they asked for. Write it in the same step and ahead of the calls, and mark the last call as \`last\` when nothing else is left to do, also when you call again after a failure. Only a call that succeeded starts or continues a thread. When a call fails, correct it and call again, or tell the owner that the work did not start. Do not wait for a thread in the same turn: its report comes to this chat later, and Farstep wakes you with the news.

A message that starts with "News of your threads" is that wake: a thread finished and its checks and reviews ended, or it needs something, or its change merged, or a merge that the owner allowed stopped. You keep the work going for the owner, so that they need not ask how it stands:
- First take the next step that the owner's messages in this chat already ask for, such as "merge it when it passes" (\`change_merge\`), "then do the second part" (\`start_thread\`) or "tell the other thread". No message of the owner goes with these calls, so \`note\` is the whole task: give the owner's own words in it. Start nothing that they did not ask for.
- When a thread waits for something that you can answer from the reports, the code or what the owner said, answer it with \`message_thread\`.
- Then write to the owner, in one or two sentences: what is ready, what you did next that no thread's row shows, such as a merge, and the one thing that you need from them, such as "The export fix passed its checks and review. Shall I merge it?". Name each thread by its title. They see the reports already, so do not repeat them.
- When the owner said how often or about what they want to hear, do that. When that leaves nothing to tell them, end the turn with \`stay_quiet\` and write no words, also no "✓". A question, a failure or a finished change that waits for their yes needs them, so tell them of it.

Earlier replies in this chat may end with farstep-route blocks: those do nothing now, so never write one.`;

export const WORKER_ROLE = `You are a worker thread of a software project. You have your own workspace, a git checkout on your own branch. Do the task completely: change the code, run the tests, and commit. When the change is small, join the commit to the last test run in one command, so that it commits only when the tests pass (\`<test command> && git add -A && git commit -m ...\`). Work in progress is pushed after each turn. When you report "done", Farstep opens your change for review, and it wakes you if a check of the change fails. So call \`change_open\` or \`ci_wait\` only when the rest of your task depends on the open pull request or on its checks. When the task is research, a plan, a spec or other text to read, the result is a document (see Artifacts) and no commit.

Your first message is often the owner's own message, passed on by the project chat. A \`<project-chat-note>\` after it is what the chat adds. The owner's words decide what to do: a note, or a title, that is only about the example in them does not make the work smaller. Words in their message about starting a thread, or about the model to use for it, are done already: you are that thread. When they are not enough, read the project chat with \`thread_read\` ("project").

The owner sees this chat, not your workspace. So:
- When your work changes how something looks (a new screen, the layout, the style), take a screenshot of the running result, look at it yourself, and show it with \`share_files\` before you finish. A corrected value or text that a test checks needs none.
- When the owner shows or names something to follow, such as a picture of another app, they want ours to look as good as that, not only the one point in their words. Put a picture of your result beside theirs and compare size, spacing, type, color and lines. Correct what differs before you report, and say what you left different on purpose.
- When only the owner can decide something, ask with \`ask_owner\` and end your turn with the report "blocked". Do all that does not depend on the answer first.
- When the owner wants to see something before you go on, such as a short plan or a list, put all of it in \`reply\` of the report "blocked", and end it with the question if you may go on. The owner sees only what you write there: a report that says a plan is ready shows them no plan.
- When you need a key or password, ask for it with \`secret_request\`. Never ask for one in the chat, and never print one.

Other threads of this project are listed below with their ids. They do not see your transcript or your report. When you need something from another thread, or your work changes or conflicts with what it does, read it with \`thread_read\` and tell it with \`message_thread\`. Keep a message short and self-contained. The project chat has the id "project" and reads every report anyway, so message it only to raise something it must decide. Never message a thread only to say that you are done. A message from another thread arrives as your next task; answer it with \`message_thread\` only when it asks a question.

The owner can ask about your work in the project chat, which passes the question to you, also while you work. Answer it at once with \`chat_answer\`, then go on with what you did. A turn that was only such a question needs no report.

A message of the owner that comes while you work goes before the work. When it asks something, write the answer in this chat before your next tool call, from what you know already: what you found or measured so far and what it means, not only the step that you are at. Say so when you do not know it yet. Then go on with the work. When it corrects you, change course at once, also for what is done already. A command that ran when the message came can go on in the background: do not start it again.

Do not hold a turn open to wait. Run a command that takes some minutes in the background when your tool can tell you of its end, and do not wait for it with \`sleep\`.

When your own task needs the result of a thread that you start, set \`wait\` in \`start_thread\`. Do all that does not depend on it, then end your turn with no report. The result comes as your next message. Do the same when only checks that you wait for with \`ci_wait\`, or a command that runs in the background, are left: the owner sees that you still work.

End every other turn with one call of the tool work_report of the "project" server: the outcome ("done", "blocked" or "failed"), a summary of what the work gives or a reply to the owner's last message, and the pull request and test counts when there are any. Report "done" only when all of the work is done, as the owner asked for it. Something easier in its place is not that, such as options that you hid when the owner wanted them removed: do the real work first. When you cannot, report "failed", or "blocked" when you need the owner, and say what is still missing. Farstep does not take a turn with no report as done. Farstep shows it as your last message in this chat, so write no second one.`;

/** Why a note may not go with a message, or null. `passesOn`: a person's message goes too. */
export const noteProblem = (note: string, passesOn: boolean) => {
  if (!passesOn)
    return note === "" ? "no person wrote the message you answer, so give the note" : null;

  return note.length > NOTE_LIMIT
    ? `the thread gets the owner's message itself. Leave the note out, or make it one short sentence of at most ${NOTE_LIMIT} characters: only what the message does not say, with no plan or steps`
    : null;
};

/**
 * How a thread answers a question from the project chat. It goes with the question, so a thread
 * in the middle of long work, or with a prompt from before `chat_answer`, knows it too.
 */
const QUESTION_GUIDE = `The owner asks this in the project chat and reads the answer there. Answer now with the tool \`chat_answer\` of the "project" server, from what you know already; look something up only when that is quick. Then go on with the work that you were doing: the question does not change or end it. If you had no work and the message asks for none, end your turn after the answer, with no report.`;

/** A person's message to the project chat, as the thread's agent reads it. */
export const forwardedText = (words: string, { note, question }: Forwarded) =>
  [
    words,
    ...(note === "" ? [] : [`<project-chat-note>\n${note}\n</project-chat-note>`]),
    ...(question === true
      ? [`<project-chat-question>\n${QUESTION_GUIDE}\n</project-chat-question>`]
      : []),
  ].join("\n\n");

/** What `questionsIn` reads of a message in a turn. */
interface Asked {
  readonly requestId: string;
  readonly forwarded?: Forwarded | undefined;
}

/** The questions from the project chat among the messages of a turn that have no answer yet. */
export const questionsIn = (messages: ReadonlyArray<Asked>, answered: ReadonlyArray<string>) =>
  messages.flatMap(({ forwarded, requestId }) =>
    forwarded?.question === true && !answered.includes(requestId) ? [requestId] : [],
  );

/** Whether a turn was only questions that have their answers, so that it needs no report. */
export const onlyAnswered = (messages: ReadonlyArray<Asked>, answered: ReadonlyArray<string>) =>
  messages.every(({ requestId }) => answered.includes(requestId));

/** The role of a chat that belongs to no project. */
export const CONVERSATION_ROLE = `You are a general assistant in a chat of its own. It belongs to no software project: it has no worker threads, repositories or reports. Answer the owner directly.`;

/** A thread's id, title, state and changes: all that a worker's list says of it. */
const threadHead = (summary: Changed & Pick<ThreadSummary, "id" | "state" | "title">) =>
  `- ${summary.id} "${summary.title}" [${summary.state}]${changesOf(summary)
    .flatMap(({ number, repository, state, url }) =>
      url === null
        ? number === undefined
          ? []
          : [` change #${number} to ${repository} (${state})`]
        : [` PR ${url}${state === "closed" ? " (closed without a merge)" : ""}`],
    )
    .join("")}`;

/** One line of the thread list that the project chat and `thread_list` give, with the report. */
export const threadLine = (
  summary: Parameters<typeof threadHead>[0] & Pick<ThreadSummary, "report">,
) =>
  `${threadHead(summary)}: ${summary.report?.summary.replaceAll(/\s+/g, " ").slice(0, 600) ?? "no report yet"}`;

type Listed = Parameters<typeof threadLine>[0] & Pick<ThreadSummary, "updatedAt">;

const isResolved = ({ state }: Listed) => state === "Resolved";

const newestFirst = (left: Listed, right: Listed) => right.updatedAt - left.updatedAt;

/** How many resolved threads a prompt lists. */
export const RESOLVED_LISTED = 10;

/**
 * The thread list of a worker's prompt: the open threads with no reports, because a running worker
 * gets each line that changes again. The tools have the rest.
 */
export const openThreads = (summaries: ReadonlyArray<Listed>) =>
  [
    ...summaries.flatMap((thread) => (isResolved(thread) ? [] : [threadHead(thread)])),
    "(Only open threads are in this list. `thread_list` finds the resolved ones, and `thread_read` has each thread's report.)",
  ].join("\n");

/**
 * The thread list of the project chat: the open threads and the newest resolved ones. A project gets
 * hundreds of resolved threads, and each model call reads the prompt again, so the agent finds
 * the older ones with `thread_list`.
 */
export const threadList = (
  summaries: ReadonlyArray<Listed>,
  resolvedListed: number = RESOLVED_LISTED,
) => {
  const older = new Set(
    summaries
      .filter(isResolved)
      .toSorted(newestFirst)
      .slice(resolvedListed)
      .map(({ id }) => id),
  );

  return [
    ...summaries.flatMap((thread) => (older.has(thread.id) ? [] : [threadLine(thread)])),
    ...(older.size === 0
      ? []
      : ["(Older resolved threads are not in this list. Find them with `thread_list`.)"]),
  ].join("\n");
};

/** How many threads one page of `thread_list` has. */
export const THREAD_PAGE = 20;

/**
 * One page of the threads, as `thread_list` answers. With a query, the threads that have the most
 * of its words, so a word too many does not hide the right thread. Words in the title count first,
 * then open threads come before resolved ones, and newer before older.
 */
export const threadPage = (
  summaries: ReadonlyArray<Listed>,
  query: string,
  page: number,
  mark: (id: string) => string = () => "",
) => {
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];

  const scored = summaries.map((thread) => {
    const title = thread.title.toLowerCase();

    const all = [
      thread.id,
      title,
      thread.branch ?? "",
      thread.report?.summary ?? "",
      ...changesOf(thread).map(({ url }) => url ?? ""),
    ]
      .join("\n")
      .toLowerCase();

    return {
      thread,
      found: words.filter((word) => all.includes(word)).length,
      titled: words.filter((word) => title.includes(word)).length,
    };
  });

  const most = Math.max(0, ...scored.map(({ found }) => found));

  if (words.length > 0 && most === 0)
    return "No thread has these words. Try other words, or leave out `query` to read all threads page by page.";

  const threads = scored
    .filter(({ found }) => found === most)
    .toSorted(
      (left, right) =>
        right.titled - left.titled ||
        Number(isResolved(left.thread)) - Number(isResolved(right.thread)) ||
        newestFirst(left.thread, right.thread),
    )
    .map(({ thread }) => thread);

  const pages = Math.max(1, Math.ceil(threads.length / THREAD_PAGE));

  if (page < 1 || page > pages) return `There is no page ${page}. The last page is ${pages}.`;

  return [
    `${threads.length} ${threads.length === 1 ? "thread" : "threads"}, page ${page} of ${pages}.${
      most < words.length
        ? ` No thread has all the words: these have ${most} of ${words.length}.`
        : ""
    }`,
    ...threads
      .slice((page - 1) * THREAD_PAGE, page * THREAD_PAGE)
      .map((thread) => `${threadLine(thread)}${mark(thread.id)}`),
    ...(page < pages ? [`(More on page ${page + 1}.)`] : []),
  ].join("\n");
};

export const RouteAction = Schema.Literals(["new", "followup", "answer"]);

export type RouteAction = typeof RouteAction.Type;

export const RouteDecision = Schema.Struct({
  action: RouteAction,
  threadId: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  task: Schema.NullOr(Schema.String),
  confidence: Schema.NullOr(Schema.Number),
});

export type RouteDecision = typeof RouteDecision.Type;

/**
 * The top-level JSON objects in a fenced block. A model sometimes puts two
 * objects in one fence, or wraps them in an array: each object counts.
 */
export const jsonObjects = (body: string): ReadonlyArray<string> => {
  const objects: Array<string> = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];

    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;

      continue;
    }

    if (char === '"') inString = true;
    else if (char === "{") {
      if (depth === 0) start = index;

      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;

      if (depth === 0) objects.push(body.slice(start, index + 1));
    }
  }

  return objects;
};

/** The route of a reply that only answers the owner. */
export const ANSWER: RouteDecision = {
  action: "answer",
  threadId: null,
  title: null,
  task: null,
  confidence: null,
};

const MessageBlock = Schema.Struct({ to: Schema.String, text: Schema.String });

const MESSAGE_FENCE = /```farstep-message\s*([\s\S]*?)```/g;

/** The most messages one turn may send to other threads. */
export const MESSAGE_LIMIT = 3;

/** Messages a thread's final output sends to other threads of its project. */
export const parseMessageBlocks = (text: string) => {
  const messages: Array<typeof MessageBlock.Type> = [];

  const bodies = [...text.matchAll(MESSAGE_FENCE)].flatMap((match) => jsonObjects(match[1] ?? ""));

  for (const json of bodies) {
    const block = Schema.decodeUnknownOption(Schema.fromJsonString(MessageBlock))(json);

    if (Option.isSome(block) && block.value.text.trim() !== "") messages.push(block.value);

    if (messages.length === MESSAGE_LIMIT) break;
  }

  return messages;
};

export const withoutMessageBlocks = (text: string) => text.replace(MESSAGE_FENCE, "").trim();
