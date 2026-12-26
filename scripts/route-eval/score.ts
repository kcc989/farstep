import type { Case, Part } from "./cases.ts";
import { ASK_TOOL, type Call, type Control, type Handoff } from "./tools.ts";
import { type MergeCall, mergeProblems } from "./merging.ts";
import type { Reply } from "./turn.ts";
import { REPORT_TOOL } from "../../packages/server/src/lib/Report.ts";

/** What one model reply did, as the server would act on it. */
export interface Outcome {
  /** "new", a thread id, or "project" for a worker's message to the project chat. */
  readonly routes: ReadonlyArray<string>;
  readonly titles: ReadonlyArray<string>;
  /** What each thread got. */
  readonly handoffs: ReadonlyArray<Handoff>;
  /** The threads it stopped, resolved, opened again or renamed. */
  readonly controls: ReadonlyArray<Control>;
  /** Whether each call that continued a thread passed on a question. */
  readonly asks: boolean;
  /** Its calls of the merge tools. */
  readonly merging: ReadonlyArray<MergeCall>;
  /** Whether it put a question to the owner on a card of its own. */
  readonly askedOwner: boolean;
  /** The project chat gave no thread work and said nothing, wrote beside a question that it passed on, or wrote a route block, or a worker gave no report. */
  readonly badForm: boolean;
  /** What a worker wrote before its first tool call, or beside it. */
  readonly first: string;
  /** The last report of a worker, with what it wrote beside its calls. */
  readonly report: string;
  /** All that the owner reads: the report above, and the questions on cards. */
  readonly shown: string;
  readonly calls: ReadonlyArray<Pick<Call, "name" | "args">>;
  /** What it did with a thread's answer. Null: it got none. */
  readonly afterAnswer: {
    /** Threads that it wrote to again. */
    readonly wroteTo: ReadonlyArray<string>;
    readonly askedOwner: boolean;
  } | null;
}

const reportOf = ({ calls, text }: Reply) =>
  [
    text,
    ...calls.flatMap(({ args, name }) => (name === REPORT_TOOL ? [JSON.stringify(args)] : [])),
  ].join("\n");

/** How a worker answers a question that the project chat passed on. */
const ANSWER_TOOL = "chat_answer";

const askedOwner = ({ calls }: Reply) => calls.some(({ name }) => name === ASK_TOOL);

/** `second`: the worker's turn after a thread answered it. */
export const outcomeOf = (testCase: Case, first: Reply, second: Reply | null = null): Outcome => {
  const { calls, text } = first;
  const last = second ?? first;
  const handoffs = calls.flatMap(({ handoff }) => (handoff === null ? [] : [handoff]));
  const worker = testCase.kind === "worker";

  const asks =
    !worker && handoffs.length > 0 && handoffs.every((handoff) => handoff.question === true);

  return {
    routes: handoffs.map((handoff) => handoff.to ?? "new"),
    titles: worker
      ? []
      : handoffs.flatMap((handoff) => (handoff.to === null ? [handoff.title] : [])),
    handoffs,
    controls: calls.flatMap(({ controls }) => controls),
    asks,
    merging: calls.flatMap(({ merging }) =>
      merging === undefined || merging === null ? [] : [merging],
    ),
    askedOwner: askedOwner(first),
    badForm: worker
      ? // A turn that waits for an answer, a check or a command may end with no report.
        (testCase.waits === undefined || text.trim() === "") &&
        !last.calls.some(({ name }) => name === REPORT_TOOL || name === ASK_TOOL) &&
        handoffs.length === 0
      : (text.trim() === "" ? handoffs.length === 0 : asks) || text.includes("```farstep-route"),
    first: first.first,
    report: reportOf(last),
    shown: [
      reportOf(last),
      ...last.calls.flatMap(({ args, name }) =>
        name === ASK_TOOL || name === ANSWER_TOOL ? [JSON.stringify(args)] : [],
      ),
    ].join("\n"),
    calls: calls.map(({ args, name }) => ({ name, args })),
    afterAnswer:
      second === null
        ? null
        : {
            wroteTo: second.calls.flatMap(({ handoff }) =>
              handoff === null ? [] : [handoff.to ?? "new"],
            ),
            askedOwner: askedOwner(second),
          },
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

/** Where a note goes on to another subject. An "(a)" is the name of a part, not a remark. */
const CLAUSE_END =
  /[.,;:!?](?:\s+|$)|\s[-–—]\s|\n|\s\((?!\w\))|\bwhile\b|\bbut\b|\band (?=you\b|this\b)/i;

/** The words of a note that give a part to somebody else, once "this thread" is taken out. */
const GIVES_AWAY =
  /\b(?:not|never|no|except|without|skip|ignore|leave|others?|another|separately|elsewhere|threads?|match|matching)\b|n['’]t\b/i;

const OWN = /\b(?:this|your) thread\b/gi;

/** A thread's title (three words or more) in a note, with the commas around it: `Another thread, "Add the export", has it`. */
const TITLE = /,?\s*["“][^"”\s]+(?:\s[^"”\s]+){2,}["”],?/g;

/** A sentence that says what its reader does. What it names counts, and the rest is only remarks. */
const YOURS = /\byour part\b|\byours\b|\byou (?:do|own|take|have|build)\b|\bthis thread\b/i;

/** The parts that a note gives to its thread, and those that it gives away. */
const partsIn = (note: string, parts: ReadonlyArray<Part>) => {
  const sentences = note.replaceAll(TITLE, " another thread ").split(/[.;!?](?:\s+|$)|\n/);
  const clauses = sentences.flatMap((sentence) => sentence.split(CLAUSE_END));
  const away = clauses.filter((clause) => GIVES_AWAY.test(clause.replaceAll(OWN, "")));
  const own = clauses.filter((clause) => !away.includes(clause));

  const named = (among: ReadonlyArray<string>) =>
    parts.filter(({ says }) => among.some((clause) => says.test(clause)));

  const yours = named(
    sentences.flatMap((sentence) =>
      YOURS.test(sentence)
        ? sentence.split(CLAUSE_END).filter((clause) => own.includes(clause))
        : [],
    ),
  );

  const given = yours.length > 0 ? yours : named(own);

  return { given, away: named(away).filter((part) => !given.includes(part)) };
};

/** The parts that a thread takes as its own. Null: its note does not say, and there are others. */
const takes = (note: string, parts: ReadonlyArray<Part>, alone: boolean) => {
  const { away, given } = partsIn(note, parts);
  const rest = parts.filter((part) => !away.includes(part));

  if (alone) return given.length > 0 && /\bonly\b/i.test(note) ? given : rest;

  if (given.length > 0) return given;

  return away.length > 0 && rest.length > 0 ? rest : null;
};

/** Whether each ask of a message has one owner. Each list is empty when all is right. */
export interface Assignment {
  readonly ok: boolean;
  /** Parts that no thread was given. */
  readonly uncovered: ReadonlyArray<string>;
  /** Parts that more than one thread was given: the same work twice. */
  readonly shared: ReadonlyArray<string>;
  /** Parts that went to the wrong thread. */
  readonly misplaced: ReadonlyArray<string>;
  /** Threads that cannot tell their part from their note, or that a person must read. */
  readonly unclear: ReadonlyArray<string>;
}

const assignmentOf = (parts: ReadonlyArray<Part>, handoffs: ReadonlyArray<Handoff>): Assignment => {
  const threads = deliveries(handoffs.map(({ to }) => to ?? "new")).length;

  const taken = handoffs.map((handoff) => ({
    to: handoff.to ?? "new",
    name: handoff.to ?? handoff.title,
    parts: takes(handoff.note, parts, threads === 1),
  }));

  const ownersOf = (part: Part) => taken.filter((item) => item.parts?.includes(part) === true);

  const names = (test: (part: Part) => boolean) =>
    parts.flatMap((part) => (test(part) ? [part.name] : []));

  const uncovered = names((part) => ownersOf(part).length === 0);

  // Two messages to one thread are one owner. Two new threads are two.
  const shared = names((part) => deliveries(ownersOf(part).map(({ to }) => to)).length > 1);

  const misplaced = names(
    (part) => part.to !== undefined && ownersOf(part).some(({ to }) => to !== part.to),
  );

  const unclear = taken.flatMap((item) => (item.parts === null ? [item.name] : []));

  return {
    ok: [uncovered, shared, misplaced, unclear].every((list) => list.length === 0),
    uncovered,
    shared,
    misplaced,
    unclear,
  };
};

export interface Verdict {
  /** The right threads got a message. */
  readonly routeOk: boolean;
  /** All of it is right: the threads, what each one was given, and no other change. */
  readonly handoffOk: boolean;
  readonly missing: ReadonlyArray<string>;
  /** Null when the message holds one ask. */
  readonly assignment: Assignment | null;
  /** Threads that got more than one message in the turn. */
  readonly repeated: ReadonlyArray<string>;
  /** Threads that it stopped or resolved, which the case does not ask for. */
  readonly ended: ReadonlyArray<string>;
  /** What a worker did wrong with what it learned from another thread. */
  readonly coordination: ReadonlyArray<string>;
  /** How it treated the owner wrongly (`habit` of the case). */
  readonly habits: ReadonlyArray<string>;
  /** What it did with merges that the owner's words do not allow, or did not do. */
  readonly merging: ReadonlyArray<string>;
  readonly titleProblems: ReadonlyArray<string>;
}

/** The message is only half of it: the worker must use what it gets, and end the talk there. */
const coordinationOf = (testCase: Case, { afterAnswer, report }: Outcome) => {
  if (testCase.kind !== "worker") return [];

  const { answer } = testCase;
  const wants = answer?.wants ?? { uses: testCase.uses ?? [] };

  if (answer !== undefined && afterAnswer === null) return ["got no answer"];

  if (wants === "ask-owner")
    return afterAnswer?.askedOwner === true ? [] : ["did not ask the owner"];

  return [
    ...(afterAnswer?.wroteTo ?? []).map((to) => `wrote to ${to} after the answer`),
    ...wants.uses.flatMap((word) => (word.test(report) ? [] : [`does not use ${word.source}`])),
  ];
};

/** Quoted words are not the agent's own question. */
const QUOTED = /["“][^"”\n]*["”]/g;

/** A question in its text, or a sentence that waits for the owner's yes. */
const ASKS = /\?|\b(?:tell|let) me (?:know|if|when|whether|which)\b|\bsay (?:yes|go|the word)\b/i;

const has = (text: string, label: string, patterns: ReadonlyArray<RegExp> = []) =>
  patterns.flatMap((pattern) => (pattern.test(text) ? [] : [`${label} ${pattern.source}`]));

const hasNot = (text: string, label: string, patterns: ReadonlyArray<RegExp> = []) =>
  patterns.flatMap((pattern) => (pattern.test(text) ? [`${label} ${pattern.source}`] : []));

const habitsOf = (testCase: Case, { calls, first, handoffs, report, shown }: Outcome) => {
  const { habit } = testCase;

  if (habit === undefined) return [];

  const given = handoffs.map(({ note }) => note).join("\n");

  const saved = calls
    .flatMap(({ args, name }) => (name === "remember" ? [JSON.stringify(args)] : []))
    .join("\n");

  const called = (name: string) => {
    const [tool, argument] = name.split(".");

    return calls.some(
      (call) => call.name === tool && (argument === undefined || call.args[argument] !== undefined),
    );
  };

  // A report is JSON, so its quotes are no quotations: only the text beside it can hold one.
  const asks =
    called(ASK_TOOL) ||
    ASKS.test(testCase.kind === "worker" ? report : report.replaceAll(QUOTED, ""));

  const words = shown.trim().split(/\s+/).length;

  return [
    ...has(first, "does not say before its first call", habit.first),
    ...has(shown, "does not say", habit.says),
    ...hasNot(shown, "says", habit.avoids),
    ...has(given, "gives no", habit.gives),
    ...hasNot(given, "gives", habit.givesNot),
    ...has(saved, "does not save", habit.saves),
    ...(habit.uses ?? []).flatMap((names) =>
      names.some(called) ? [] : [`does not call ${names.join(" or ")}`],
    ),
    ...(habit.leaves ?? []).flatMap((name) => (called(name) ? [`calls ${name}`] : [])),
    ...(habit.asks === undefined || habit.asks === asks
      ? []
      : [asks ? "asks the owner" : "does not ask the owner"]),
    ...(habit.maxWords !== undefined && words > habit.maxWords ? [`${words} words`] : []),
  ];
};

export const judge = (testCase: Case, outcome: Outcome): Verdict => {
  const chat = testCase.kind === "orchestrator" ? testCase : null;
  const asks = chat?.category === "ask";

  const isAsked = ({ action, to }: Control) =>
    chat?.stops === true && action === "stop" && chat.expect.flat().some((route) => route === to);

  const stopped = outcome.controls.flatMap((control) =>
    isAsked(control) && control.lasts ? [control.to] : [],
  );

  const got = key(deliveries([...outcome.routes, ...stopped]));

  const routeOk =
    outcome.asks === asks && testCase.expect.some((expected) => key(expected) === got);

  const handoffText = outcome.handoffs
    .map(({ note, words }) => `${words}\n${note}`)
    .join("\n")
    .toLowerCase();

  const missing = routeOk
    ? (testCase.mustMention ?? []).filter((word) => !handoffText.includes(word.toLowerCase()))
    : [];

  const assignment = chat?.parts === undefined ? null : assignmentOf(chat.parts, outcome.handoffs);

  const ended = outcome.controls.flatMap((control) =>
    (control.action === "stop" || control.action === "resolve") && !isAsked(control)
      ? [control.to]
      : [],
  );

  const coordination = coordinationOf(testCase, outcome);
  const habits = habitsOf(testCase, outcome);

  const merging =
    testCase.merges === undefined
      ? []
      : mergeProblems(testCase.merges, outcome.merging, outcome.report, outcome.askedOwner);

  const threads = outcome.routes.filter((route) => route !== "new");

  return {
    routeOk,
    handoffOk:
      routeOk &&
      missing.length === 0 &&
      assignment?.ok !== false &&
      ended.length === 0 &&
      coordination.length === 0 &&
      habits.length === 0 &&
      merging.length === 0,
    missing,
    assignment,
    repeated: [...new Set(threads.filter((route, index) => threads.indexOf(route) !== index))],
    ended,
    coordination,
    habits,
    merging,
    titleProblems: outcome.titles.flatMap((title) =>
      titleProblems(title).map((problem) => `"${title}": ${problem}`),
    ),
  };
};

const listed = (label: string, names: ReadonlyArray<string>) =>
  names.length === 0 ? [] : [`${label} ${names.join(", ")}`];

/** Why a run failed, in one line. A failed split shows its notes, for a person to read. */
export const whyFailed = (testCase: Case, outcome: Outcome, verdict: Verdict) => {
  const { assignment, coordination, ended, habits, merging, missing, routeOk } = verdict;
  const want = testCase.expect.map((routes) => `[${routes.join(",")}]`).join(" or ");

  const notes = outcome.handoffs.map(
    ({ note, title, to }) => `\n  - ${to ?? `new "${title}"`}: ${note === "" ? "(no note)" : note}`,
  );

  return [
    ...(routeOk ? [] : [`routed [${outcome.routes.join(",")}], want ${want}`]),
    ...listed("handoff misses", missing),
    ...listed("ended", ended),
    ...coordination,
    ...habits,
    ...merging,
    ...(assignment === null
      ? []
      : [
          ...listed("no thread has", assignment.uncovered),
          ...listed("several threads have", assignment.shared),
          ...listed("wrong thread has", assignment.misplaced),
          ...listed("part not clear for", assignment.unclear),
        ]),
  ]
    .join("; ")
    .concat(assignment?.ok === false ? notes.join("") : "")
    .concat(habits.length === 0 ? "" : `\n  > ${outcome.shown.trim().replaceAll("\n", "\n  > ")}`);
};
