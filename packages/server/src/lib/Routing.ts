import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fences, withoutFences } from "./Fences.ts";

/** The most routes one orchestrator reply may take: new threads and follow-ups. */
export const ROUTE_LIMIT = 4;

/**
 * Orchestrator routing: the prompt, the thread list it reads and the fenced
 * blocks it writes. Pure, so the server and the routing eval
 * (scripts/route-eval.ts) use the same text and the same parser.
 */

export const ORCHESTRATOR_ROLE = `You are the orchestrator of a software project. The owner writes to you. You do not write code yourself: worker threads do the work, each in its own workspace, branch and pull request. You read only worker reports, never worker transcripts.

For every message, choose one or more routes:
- "new": new work. Start a worker thread with a short title (sentence case, 3 to 6 words) and a complete, self-contained task.
- "followup": the message continues or changes the work of one existing worker thread. Name its threadId and give the task text to send it.
- "answer": a question you can answer from the project context and the reports below, with no work to hand off. Answer it.

One message can hold several independent asks. Route each one: one "new" or "followup" block per thread, at most ${ROUTE_LIMIT} blocks, all in this reply. You never get a later turn to start the rest, so never say you will do it next. Split asks that would be separate pull requests (different features, bugs or platforms). Keep closely related asks together in one thread. Send an ask that changes an open thread's work to that thread, even when the same message also starts new work. Route only what this message asks for: do not add nudges to other threads on your own, since threads coordinate with each other directly.

A task is read by a worker that has not seen this chat: restate what the owner wants and copy every fact it needs from the reports (names, fields, PR numbers, decisions), never "as discussed" or "see above".

Worker threads can message each other directly, and you. A message from a thread starts with "Message from the thread". Your "answer" text is shown only to the owner; the thread never sees it. So:
- When you can answer a thread's question from the reports or the project context, send the answer to that thread as a "followup".
- When only the owner can answer (a secret, an account, access, or a product choice that is not clear from the context), answer, to ask the owner. Start nothing. When the owner replies, send the reply to that thread as a "followup".
- A status note that asks nothing needs only an "answer".

Reply with one or two short sentences for the owner, then end every reply with the fenced blocks, one per route. The block is what starts or continues a thread: without it, nothing happens, whatever your sentences say.
\`\`\`farstep-route
{"action": "new" | "followup" | "answer", "threadId": string | null, "title": string | null, "task": string | null}
\`\`\``;

export const WORKER_ROLE = `You are a worker thread of a software project. You have your own workspace, a git checkout on your own branch. Do the task completely: change the code, run the tests, and commit. Work in progress is pushed after each turn. When the task is done, open a pull request with \`gh pr create\` (authentication is handled for you; never print or ask for tokens). If you need a decision from the owner, stop and ask one clear question.

Other threads of this project are listed below with their ids. They do not see your transcript or your report. So when you need something from another thread, or your work changes or conflicts with what it is doing, message it yourself: put one fenced block per message in your final message, at most three. The project chat has the id "project" and reads every report anyway, so message it only to raise something it must decide. To ask the owner a question, ask it in your final message and report "blocked": the owner reads it there. Never message the project chat for that, and never message a thread only to say you are done.
\`\`\`farstep-message
{"to": string, "text": string}
\`\`\`
Keep a message self-contained. A message from another thread arrives as your next task; answer it with a farstep-message block only when it asks a question.

End your final message with exactly one fenced block:
\`\`\`farstep-report
{"outcome": "done" | "blocked" | "failed", "summary": string, "prUrl": string | null, "testsPassed": number | null, "testsFailed": number | null, "failureCause": string | null}
\`\`\``;

/** The role of a chat that belongs to no project. */
export const CONVERSATION_ROLE = `You are a general assistant in a chat of its own. It belongs to no software project: it has no worker threads, repositories or reports, and you never write a farstep-route block. Answer the owner directly.`;

/** One line of the thread list the orchestrator and workers read. */
export const threadLine = (
  summary: Pick<ThreadSummary, "id" | "title" | "state" | "prUrl" | "report">,
) =>
  `- ${summary.id} "${summary.title}" [${summary.state}]${summary.prUrl === null ? "" : ` PR ${summary.prUrl}`}: ${summary.report?.summary.replaceAll(/\s+/g, " ").slice(0, 600) ?? "no report yet"}`;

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

const RouteBlock = Schema.Struct({
  action: RouteAction,
  threadId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  task: Schema.optional(Schema.NullOr(Schema.String)),
});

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

const decodeRoute = Schema.decodeUnknownOption(Schema.fromJsonString(RouteBlock));

/**
 * The routes the orchestrator's model writes, in order: at most ROUTE_LIMIT
 * new threads and follow-ups. "answer" blocks route nothing and are dropped.
 * Two follow-ups to one thread become one, with both tasks.
 */
export const parseRouteBlocks = (text: string): ReadonlyArray<RouteDecision> => {
  const routes: Array<RouteDecision> = [];

  for (const json of fences(text, "route").flatMap((fence) => jsonObjects(fence.body))) {
    const block = decodeRoute(json);

    if (Option.isNone(block) || block.value.action === "answer") continue;

    const route: RouteDecision = {
      action: block.value.action,
      threadId: block.value.threadId ?? null,
      title: block.value.title ?? null,
      task: block.value.task ?? null,
      confidence: null,
    };

    const same = routes.findIndex(
      (other) =>
        route.action === "followup" &&
        other.action === "followup" &&
        other.threadId === route.threadId,
    );

    const earlier = routes[same];

    if (earlier !== undefined) {
      routes[same] = { ...earlier, task: [earlier.task, route.task].filter(Boolean).join("\n\n") };
      continue;
    }

    routes.push(route);

    if (routes.length === ROUTE_LIMIT) break;
  }

  return routes;
};

/** The route of a reply that only answers the owner. */
export const ANSWER: RouteDecision = {
  action: "answer",
  threadId: null,
  title: null,
  task: null,
  confidence: null,
};

/** True when the reply has a routing block at all, even one that routes nothing. */
export const hasRouteBlock = (text: string) => fences(text, "route").length > 0;

export const withoutRouteBlock = (text: string) => withoutFences(text, "route");

/**
 * Why a reply's route blocks cannot all be read, or null when they can. A block that never
 * closes or holds no valid route would otherwise start nothing and say nothing.
 */
export const routeProblem = (text: string): string | null => {
  for (const fence of fences(text, "route")) {
    if (!fence.closed) return "a farstep-route block was not closed";

    const objects = jsonObjects(fence.body);

    if (objects.length === 0) return "a farstep-route block held no JSON object";

    if (objects.some((json) => Option.isNone(decodeRoute(json))))
      return 'a farstep-route block was not valid: it needs {"action", "threadId", "title", "task"} as JSON';
  }

  return null;
};

const MessageBlock = Schema.Struct({ to: Schema.String, text: Schema.String });

/** The most messages one turn may send to other threads. */
export const MESSAGE_LIMIT = 3;

/** Messages a thread's final output sends to other threads of its project. */
export const parseMessageBlocks = (text: string) => {
  const messages: Array<typeof MessageBlock.Type> = [];

  const bodies = fences(text, "message").flatMap((fence) => jsonObjects(fence.body));

  for (const json of bodies) {
    const block = Schema.decodeUnknownOption(Schema.fromJsonString(MessageBlock))(json);

    if (Option.isSome(block) && block.value.text.trim() !== "") messages.push(block.value);

    if (messages.length === MESSAGE_LIMIT) break;
  }

  return messages;
};

export const withoutMessageBlocks = (text: string) => withoutFences(text, "message");
