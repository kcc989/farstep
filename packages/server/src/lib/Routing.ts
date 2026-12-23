import { type Changed, changesOf, type ThreadSummary } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The most threads the project chat may start or write to for one message. */
export const ROUTE_LIMIT = 4;

/**
 * Orchestrator routing: the prompt and the thread list it reads. It starts and
 * continues threads with the tools of the `project` server (lib/ProjectMcp.ts).
 * Workers write to each other with fenced blocks, read here. Pure, so the server
 * and the routing eval (scripts/route-eval.ts) use the same text and parser.
 */

export const ORCHESTRATOR_ROLE = `You are the orchestrator of a software project. The owner writes to you. You do not write code yourself: worker threads do the work, each in its own workspace, branch and pull request. You read only worker reports, never worker transcripts.

For every message, choose one or more of these:
- New work: start a worker thread with \`thread_start\`. Give a short title (sentence case, 3 to 6 words) and a complete, self-contained task.
- The message continues or changes the work of one existing worker thread: send it there with \`thread_message\`.
- A question you can answer from the project context and the reports below, with no work to hand off: answer it, and call neither tool.

One message can hold several independent asks. Route each one: one call per thread, at most ${ROUTE_LIMIT} calls, all in this turn. You never get a later turn to start the rest, so never say you will do it next. Split asks that would be separate pull requests (different features, bugs or platforms). Keep closely related asks together in one thread. Send an ask that changes an open thread's work to that thread, even when the same message also starts new work. Route only what this message asks for: do not add nudges to other threads on your own, since threads coordinate with each other directly.

A task is read by a worker that has not seen this chat: restate what the owner wants and copy every fact it needs from the reports (names, fields, PR numbers, decisions), never "as discussed" or "see above".

Worker threads can message each other directly, and you. A message from a thread starts with "Message from the thread". What you write here is shown only to the owner; the thread never sees it. So:
- When you can answer a thread's question from the reports or the project context, send the answer to that thread with \`thread_message\`.
- When only the owner can answer (a secret, an account, access, or a product choice that is not clear from the context), ask the owner here. Start nothing. When the owner replies, send the reply to that thread with \`thread_message\`.
- A status note that asks nothing needs only a short reply here.

Make the calls first, then tell the owner in one or two short sentences what you started or sent. Only a call that succeeded starts or continues a thread, whatever your sentences say. When a call fails, correct it and call again, or tell the owner that the work did not start. Do not wait for a thread in the same turn: its report comes to this chat later. Earlier replies in this chat may end with farstep-route blocks: those do nothing now, so never write one.`;

export const WORKER_ROLE = `You are a worker thread of a software project. You have your own workspace, a git checkout on your own branch. Do the task completely: change the code, run the tests, and commit. Work in progress is pushed after each turn. When the task is done, open a pull request with \`gh pr create\` (authentication is handled for you; never print or ask for tokens). If you need a decision from the owner, stop and ask one clear question.

Other threads of this project are listed below with their ids. They do not see your transcript or your report. So when you need something from another thread, or your work changes or conflicts with what it is doing, message it yourself: put one fenced block per message in your final message, at most three. The project chat has the id "project" and reads every report anyway, so message it only to raise something it must decide. To ask the owner a question, ask it in your final message and report "blocked": the owner reads it there. Never message the project chat for that, and never message a thread only to say you are done.
\`\`\`farstep-message
{"to": string, "text": string}
\`\`\`
Keep a message self-contained. A message from another thread arrives as your next task; answer it with a farstep-message block only when it asks a question.

End every turn with one call of the tool work_report of the "project" server: the outcome ("done", "blocked" or "failed"), a summary, and the pull request and test counts when there are any. Report "done" only when all of the work is done. Farstep does not take a turn with no report as done. Then write your final message for the owner; do not repeat the report's fields in it.`;

/** The role of a chat that belongs to no project. */
export const CONVERSATION_ROLE = `You are a general assistant in a chat of its own. It belongs to no software project: it has no worker threads, repositories or reports. Answer the owner directly.`;

/** One line of the thread list the orchestrator and workers read. */
export const threadLine = (
  summary: Changed & Pick<ThreadSummary, "id" | "report" | "state" | "title">,
) =>
  `- ${summary.id} "${summary.title}" [${summary.state}]${changesOf(summary)
    .flatMap(({ url }) => (url === null ? [] : [` PR ${url}`]))
    .join(
      "",
    )}: ${summary.report?.summary.replaceAll(/\s+/g, " ").slice(0, 600) ?? "no report yet"}`;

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
