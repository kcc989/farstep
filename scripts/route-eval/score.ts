import {
  hasRouteBlock,
  parseMessageBlocks,
  parseRouteBlocks,
} from "../../packages/server/src/lib/Routing.ts";
import type { Case } from "./cases.ts";

/** What one model reply did, as the server would act on it. */
export interface Outcome {
  /** "new", a thread id, or "project" for a worker's message to the project chat. */
  readonly routes: ReadonlyArray<string>;
  readonly titles: ReadonlyArray<string>;
  /** Every text handed to another thread: worker tasks and messages. */
  readonly handoffs: ReadonlyArray<string>;
  /** The reply had no routing block (orchestrator) or no report block (worker). */
  readonly noBlock: boolean;
}

export const outcomeOf = (
  testCase: Case,
  text: string,
  threadIds: ReadonlySet<string>,
): Outcome => {
  if (testCase.kind === "worker") {
    const messages = parseMessageBlocks(text);

    return {
      routes: messages.map((message) => message.to),
      titles: [],
      handoffs: messages.map((message) => message.text),
      noBlock: !/```farstep-report/.test(text),
    };
  }

  const routes = parseRouteBlocks(text);
  const out: Array<string> = [];
  const titles: Array<string> = [];
  const handoffs: Array<string> = [];

  for (const route of routes) {
    // The server starts a new thread for a follow-up to an unknown thread.
    const known =
      route.action === "followup" && route.threadId !== null && threadIds.has(route.threadId);

    out.push(known ? (route.threadId ?? "new") : "new");
    handoffs.push(route.task ?? "");

    if (!known) titles.push(route.title ?? "");
  }

  return { routes: out, titles, handoffs, noBlock: !hasRouteBlock(text) };
};

const key = (routes: ReadonlyArray<string>) => routes.toSorted().join(",");

/** The thread list counts a thread once: a follow-up and a message to the same thread are one delivery. */
const deliveries = (routes: ReadonlyArray<string>) => {
  const news = routes.filter((route) => route === "new");
  const threads = [...new Set(routes.filter((route) => route !== "new"))];

  return [...news, ...threads];
};

/** A title for the thread list: 3 to 6 words, sentence case, no end stop. */
export const titleProblems = (title: string) => {
  const words = title
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");

  const problems: Array<string> = [];

  if (words.length < 3 || words.length > 6) problems.push(`${words.length} words`);

  if (/[.!?]$/.test(title.trim())) problems.push("end stop");

  const capitalized = words
    .slice(1)
    .filter((word) => /^[A-Z][a-z]+$/.test(word) && word.length > 3).length;

  if (words.length > 2 && capitalized > (words.length - 1) / 2) problems.push("title case");

  return problems;
};

export interface Verdict {
  readonly routeOk: boolean;
  readonly handoffOk: boolean;
  readonly missing: ReadonlyArray<string>;
  readonly titleProblems: ReadonlyArray<string>;
}

export const judge = (testCase: Case, outcome: Outcome): Verdict => {
  const got = key(deliveries(outcome.routes));
  const routeOk = testCase.expect.some((expected) => key(expected) === got);
  const handoffText = outcome.handoffs.join("\n").toLowerCase();

  const missing = routeOk
    ? (testCase.mustMention ?? []).filter((word) => !handoffText.includes(word.toLowerCase()))
    : [];

  return {
    routeOk,
    handoffOk: routeOk && missing.length === 0,
    missing,
    titleProblems: outcome.titles.flatMap((title) =>
      titleProblems(title).map((problem) => `"${title}": ${problem}`),
    ),
  };
};
