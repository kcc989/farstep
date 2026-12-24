import type { Case } from "./cases.ts";
import type { Handoff } from "./tools.ts";

/** What a model wrote in one turn, and the calls that started or continued a thread. */
export interface Reply {
  readonly text: string;
  readonly handoffs: ReadonlyArray<Handoff>;
}

/** What one model reply did, as the server would act on it. */
export interface Outcome {
  /** "new", a thread id, or "project" for a worker's message to the project chat. */
  readonly routes: ReadonlyArray<string>;
  readonly titles: ReadonlyArray<string>;
  /** Every text handed to another thread: worker tasks and messages. */
  readonly handoffs: ReadonlyArray<string>;
  /** Whether each call that continued a thread passed on a question. */
  readonly asks: boolean;
  /** The project chat said nothing (or something beside a question that it passed on) or wrote a route block, or a worker said nothing. */
  readonly badForm: boolean;
}

export const outcomeOf = (testCase: Case, { text, handoffs }: Reply): Outcome => {
  if (testCase.kind === "worker") {
    return {
      routes: handoffs.map((handoff) => handoff.to ?? "new"),
      titles: [],
      handoffs: handoffs.map((handoff) => handoff.text),
      asks: false,
      badForm: text.trim() === "",
    };
  }

  const asks = handoffs.length > 0 && handoffs.every((handoff) => handoff.question === true);

  return {
    routes: handoffs.map((handoff) => handoff.to ?? "new"),
    asks,
    titles: handoffs.flatMap((handoff) => (handoff.to === null ? [handoff.title] : [])),
    handoffs: handoffs.map((handoff) => handoff.text),
    badForm: (text.trim() === "") !== asks || text.includes("```farstep-route"),
  };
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
  const asks = testCase.kind === "orchestrator" && testCase.category === "ask";

  const routeOk =
    outcome.asks === asks && testCase.expect.some((expected) => key(expected) === got);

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
