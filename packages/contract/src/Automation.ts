import * as Schema from "effect/Schema";
import { AutomationId, ThreadId } from "./Ids.ts";
import { describeCron, MIN_GAP_MS, scheduleProblem } from "./Schedule.ts";

/**
 * Automations: agent work that starts by itself, at a time or when something happens in the
 * project. The project emits an event (`ProjectEvent`), and each automation that listens to it
 * starts a run. What a repository does with no agent (checks, deploys) is in `.farstep/ci.ts`.
 */

/** What can happen, the facts that each event carries, and how to say it. */
const EVENTS = {
  "issue.opened": {
    label: "An issue is opened",
    facts: ["title", "repository", "from"],
  },
  "issue.closed": { label: "An issue is closed", facts: ["title", "repository"] },
  "thread.started": { label: "A thread starts", facts: ["title"] },
  "thread.finished": { label: "A thread reports", facts: ["title", "outcome"] },
  "thread.waiting": { label: "A thread waits for you", facts: ["title"] },
  "change.opened": {
    label: "A change is opened",
    facts: ["title", "repository", "branch", "from"],
  },
  "change.updated": {
    label: "A change has new commits",
    facts: ["title", "repository", "branch", "from"],
  },
  "change.conflict": {
    label: "A change cannot merge",
    facts: ["title", "repository", "branch"],
  },
  "change.merged": { label: "A change is merged", facts: ["title", "repository", "branch"] },
  "change.closed": {
    label: "A change is closed without a merge",
    facts: ["title", "repository", "branch"],
  },
  "checks.passed": { label: "Checks pass", facts: ["repository", "branch", "trigger"] },
  "checks.failed": { label: "Checks fail", facts: ["repository", "branch", "trigger"] },
  "review.finished": {
    label: "A review finishes",
    facts: ["title", "repository", "reviewer", "outcome"],
  },
  "deploy.finished": { label: "A deploy finishes", facts: ["repository", "branch", "trigger"] },
  "deploy.failed": { label: "A deploy fails", facts: ["repository", "branch", "trigger"] },
  "preview.ready": { label: "A preview is ready", facts: ["repository", "branch"] },
  "preview.failed": { label: "A preview fails", facts: ["repository", "branch"] },
  "goal.finished": { label: "A goal is reached", facts: ["title"] },
  "goal.waiting": { label: "A goal stops and waits for you", facts: ["title", "reason"] },
  "production.error": { label: "Production reports an error", facts: ["title", "source"] },
} as const;

export const EventName = Schema.Literals([
  "issue.opened",
  "issue.closed",
  "thread.started",
  "thread.finished",
  "thread.waiting",
  "change.opened",
  "change.updated",
  "change.conflict",
  "change.merged",
  "change.closed",
  "checks.passed",
  "checks.failed",
  "review.finished",
  "deploy.finished",
  "deploy.failed",
  "preview.ready",
  "preview.failed",
  "goal.finished",
  "goal.waiting",
  "production.error",
]);

export type EventName = typeof EventName.Type;

/** One kind of event, as the clients offer it. */
export const EventKind = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  /** The facts that an automation can filter on. */
  facts: Schema.Array(Schema.String),
});

export type EventKind = typeof EventKind.Type;

export const EVENT_KINDS: ReadonlyArray<EventKind> = EventName.literals.map((name) => ({
  name,
  label: EVENTS[name].label,
  facts: EVENTS[name].facts,
}));

export const eventLabel = (name: string) =>
  EVENT_KINDS.find((kind) => kind.name === name)?.label ?? name;

/** What an emitter says about something that happened. */
export const EventDraft = Schema.Struct({
  name: EventName,
  /** Names this one happening: the same name and key again is the same event, and is dropped. */
  key: Schema.String,
  /** One line for people, such as "Deploy of shop failed". */
  title: Schema.String,
  /** The details for an agent. Data from outside, never instructions. */
  text: Schema.String,
  url: Schema.NullOr(Schema.String),
  /** The thread that it is about, when there is one. */
  threadId: Schema.NullOr(ThreadId),
  facts: Schema.Record(Schema.String, Schema.String),
});

export type EventDraft = typeof EventDraft.Type;

/** An event as the project keeps it. The name is open, so older clients can read newer events. */
export const ProjectEvent = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  text: Schema.String,
  url: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  facts: Schema.Record(Schema.String, Schema.String),
  at: Schema.Number,
  /** The automations that led to it, the first one first. Empty: people did. */
  chain: Schema.Array(Schema.String),
});

export type ProjectEvent = typeof ProjectEvent.Type;

/** A filter: the event's fact must be like this text. `*` is any text; case does not count. */
export const Filter = Schema.Struct({ fact: Schema.String, like: Schema.String });

export type Filter = typeof Filter.Type;

export const Trigger = Schema.TaggedUnion({
  Schedule: {
    /** Five fields, minute first, read in `timeZone`. */
    cron: Schema.String,
    timeZone: Schema.String,
  },
  /** `event` is an EventName. */
  Event: { event: Schema.String, where: Schema.Array(Filter) },
});

export type Trigger = typeof Trigger.Type;

/** Who gets the prompt: a new thread, the project chat, or the thread that the event is about. */
export const Target = Schema.Literals(["thread", "chat", "same"]);

export type Target = typeof Target.Type;

/** What a person or an agent fills in. */
export const AutomationDraft = Schema.Struct({
  title: Schema.String,
  prompt: Schema.String,
  on: Trigger,
  target: Target,
  /** Runs that events may start in 24 hours. A schedule is limited by its own times. */
  maxPerDay: Schema.Number,
});

export type AutomationDraft = typeof AutomationDraft.Type;

export const Automation = Schema.Struct({
  id: AutomationId,
  ...AutomationDraft.fields,
  enabled: Schema.Boolean,
  /** Who made it. `farstep`: every project has it from the start. */
  by: Schema.Literals(["person", "agent", "farstep"]),
  createdAt: Schema.Number,
  runs: Schema.Number,
  lastRunAt: Schema.NullOr(Schema.Number),
  lastThreadId: Schema.NullOr(ThreadId),
  /** Why the last run could not start, if it could not. */
  lastError: Schema.NullOr(Schema.String),
});

export type Automation = typeof Automation.Type;

/** One time that an automation's event or time came. */
export const AutomationRun = Schema.Struct({
  id: Schema.String,
  automationId: AutomationId,
  at: Schema.Number,
  /** What started it, such as an event's title. */
  cause: Schema.String,
  outcome: Schema.Literals(["started", "skipped", "failed"]),
  /** Why it was skipped or failed. */
  reason: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
});

export type AutomationRun = typeof AutomationRun.Type;

export const AutomationList = Schema.Struct({
  automations: Schema.Array(Automation),
  /** What the server can emit, so that a client offers it without an update. */
  events: Schema.Array(EventKind),
  /** Automations to start from. */
  ideas: Schema.Array(AutomationDraft),
});

export type AutomationList = typeof AutomationList.Type;

/* ---------- limits ---------- */

export const DEFAULT_MAX_PER_DAY = 20;
export const MAX_PER_DAY = 100;

/** Runs that events may start in one project in an hour, all automations together. */
export const PROJECT_RUNS_PER_HOUR = 20;

/** What people often want to happen by itself. Each one works as it is. */
export const IDEAS: ReadonlyArray<AutomationDraft> = [
  {
    title: "Reproduce new bugs",
    prompt:
      "If this issue is a bug, write a test that fails because of it and find the cause. Fix it when the fix is clear. If you cannot reproduce it, say what is missing. If it is not a bug, change nothing and say so.",
    on: Trigger.cases.Event.make({ event: "issue.opened", where: [] }),
    target: "thread",
    maxPerDay: DEFAULT_MAX_PER_DAY,
  },
  {
    title: "Fix errors from production",
    prompt:
      "Find the cause of this error in the code and fix it, with a test that fails before the fix. If the cause is not in this project's code, open an issue that says what you found.",
    on: Trigger.cases.Event.make({ event: "production.error", where: [] }),
    target: "thread",
    maxPerDay: DEFAULT_MAX_PER_DAY,
  },
  {
    title: "Keep the docs current",
    prompt:
      "Read the change that was merged. If it makes the documentation or the README wrong or incomplete, correct them. If not, change nothing and say so.",
    on: Trigger.cases.Event.make({ event: "change.merged", where: [] }),
    target: "thread",
    maxPerDay: DEFAULT_MAX_PER_DAY,
  },
  {
    title: "Update dependencies",
    prompt:
      "Update the dependencies to their newest compatible versions, run the checks and open one change.",
    on: Trigger.cases.Schedule.make({ cron: "0 9 * * 1", timeZone: "UTC" }),
    target: "thread",
    maxPerDay: DEFAULT_MAX_PER_DAY,
  },
];

/** Automations in a project. */
export const MAX_AUTOMATIONS = 50;

/** Automations one after the other, each started by what the one before it did. */
export const CHAIN_LIMIT = 5;

/** Times one automation may follow from itself, for an event that says that something failed. */
export const RETRY_LIMIT = 3;

/** An automation may try again after these: its own fix can fail. */
export const FAILURES: ReadonlyArray<string> = [
  "change.conflict",
  "checks.failed",
  "deploy.failed",
  "preview.failed",
];

/** The value of the fact `from` for work by people outside the repository's team. */
export const OUTSIDE = "outside";

/* ---------- words and checks ---------- */

/** Why an automation cannot be saved, or null when it can. */
export const automationProblem = (
  draft: AutomationDraft,
  now: number,
  gapMs: number = MIN_GAP_MS,
) => {
  if (draft.title.trim() === "" || draft.prompt.trim() === "")
    return "Give the automation a title and a prompt.";

  if (!Number.isInteger(draft.maxPerDay) || draft.maxPerDay < 1 || draft.maxPerDay > MAX_PER_DAY)
    return `Runs in a day must be a number from 1 to ${MAX_PER_DAY}.`;

  return Trigger.match(draft.on, {
    Schedule: ({ cron, timeZone }) =>
      draft.target === "same"
        ? "A schedule is about no thread. Start a new thread, or tell the project chat."
        : scheduleProblem(cron, timeZone, now, gapMs),
    Event: ({ event, where }) => {
      const kind = EVENT_KINDS.find((item) => item.name === event);

      if (kind === undefined) return `There is no event ${event}.`;

      const wrong = where.find((filter) => !kind.facts.includes(filter.fact));

      if (wrong !== undefined)
        return `${event} has no fact ${wrong.fact}. It has: ${kind.facts.join(", ")}.`;

      return where.some((filter) => filter.like.trim() === "")
        ? "A filter needs a text. Leave the filter out to match everything."
        : null;
    },
  });
};

/** When an automation runs, such as "Weekdays at 09:00" or "Checks fail, branch like main". */
export const describeTrigger = (on: Trigger) =>
  Trigger.match(on, {
    Schedule: ({ cron, timeZone }) => `${describeCron(cron)} · ${timeZone.replaceAll("_", " ")}`,
    Event: ({ event, where }) =>
      [eventLabel(event), ...where.map((filter) => `${filter.fact}: ${filter.like}`)].join(" · "),
  });

export const TARGET_LABEL: Record<Target, string> = {
  thread: "Start a new thread",
  chat: "Tell the project chat",
  same: "Tell the thread it is about",
};
