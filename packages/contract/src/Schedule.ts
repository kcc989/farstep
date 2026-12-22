import * as Cron from "effect/Cron";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ScheduledTaskId, ThreadId } from "./Ids.ts";

/**
 * A scheduled task: on each cron tick the project starts a worker thread with
 * the prompt (in a conversation, the prompt goes to the conversation itself).
 */
export const ScheduledTask = Schema.Struct({
  id: ScheduledTaskId,
  title: Schema.String,
  prompt: Schema.String,
  /** Five fields, minute first, read in `timeZone`. */
  cron: Schema.String,
  /** IANA time zone, such as Europe/London. */
  timeZone: Schema.String,
  paused: Schema.Boolean,
  createdAt: Schema.Number,
  runs: Schema.Number,
  lastRunAt: Schema.NullOr(Schema.Number),
  lastThreadId: Schema.NullOr(ThreadId),
  /** Why the last run could not start, if it could not. */
  lastError: Schema.NullOr(Schema.String),
});

export type ScheduledTask = typeof ScheduledTask.Type;

/** The repeat choices the app shows. Anything else is a custom cron expression. */
export const Repeat = Schema.Literals(["hourly", "daily", "weekdays", "weekly", "custom"]);

export type Repeat = typeof Repeat.Type;

/** Two runs of one task must be at least this far apart. */
export const MIN_GAP_MS = 15 * 60_000;

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const pad = (value: number) => String(value).padStart(2, "0");

/** `HH:MM` to hour and minute; null when it is not a time of day. */
export const parseTime = (time: string) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());

  if (match === null) return null;

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (hour > 23 || minute > 59) return null;

  return { hour, minute };
};

/** The cron expression for a repeat choice. `custom` passes the expression through. */
export const cronFor = (repeat: Repeat, time: string, weekday: number, custom: string) => {
  const at = parseTime(time) ?? { hour: 9, minute: 0 };

  switch (repeat) {
    case "hourly":
      return `${at.minute} * * * *`;
    case "daily":
      return `${at.minute} ${at.hour} * * *`;
    case "weekdays":
      return `${at.minute} ${at.hour} * * 1-5`;
    case "weekly":
      return `${at.minute} ${at.hour} * * ${weekday}`;
    case "custom":
      return custom.trim().replace(/\s+/g, " ");
  }
};

/** A plain number in a cron field, no larger than `max`. */
const plain = (value: string, max: number) => /^\d+$/.test(value) && Number(value) <= max;

/** The repeat choice a cron expression came from, for editing; `custom` when none fits. */
export const repeatOf = (cron: string) => {
  const parts = cron.trim().split(/\s+/);
  const [minute = "", hour = "", day = "", month = "", weekday = ""] = parts;

  const time =
    plain(hour, 23) && plain(minute, 59) ? `${pad(Number(hour))}:${pad(Number(minute))}` : "09:00";

  const choice = (repeat: Repeat, weekdayIndex = 1) => ({ repeat, time, weekday: weekdayIndex });

  if (parts.length !== 5 || day !== "*" || month !== "*" || !plain(minute, 59))
    return choice("custom");

  if (hour === "*" && weekday === "*")
    return { repeat: "hourly" as const, time: `00:${pad(Number(minute))}`, weekday: 1 };

  if (!plain(hour, 23)) return choice("custom");

  if (weekday === "*") return choice("daily");

  if (weekday === "1-5") return choice("weekdays");

  if (plain(weekday, 6)) return choice("weekly", Number(weekday));

  return choice("custom");
};

/** A sentence for the schedule, such as "Weekdays at 09:00". */
export const describeCron = (cron: string) => {
  const { repeat, time, weekday } = repeatOf(cron);

  switch (repeat) {
    case "hourly":
      return `Hourly at :${time.slice(3)}`;
    case "daily":
      return `Daily at ${time}`;
    case "weekdays":
      return `Weekdays at ${time}`;
    case "weekly":
      return `${WEEKDAYS[weekday] ?? "Monday"}s at ${time}`;
    case "custom":
      return `Cron ${cron}`;
  }
};

const parse = (cron: string, timeZone: string) =>
  cron.trim().split(/\s+/).length === 5 ? Result.getOrNull(Cron.parse(cron, timeZone)) : null;

/** The next `count` run times after `now`, in epoch milliseconds; empty when the schedule is invalid. */
export const nextRuns = (cron: string, timeZone: string, now: number, count: number) => {
  const parsed = parse(cron, timeZone);
  const out: Array<number> = [];

  if (parsed === null) return out;

  for (const at of Cron.sequence(parsed, now)) {
    out.push(at.getTime());

    if (out.length >= count) break;
  }

  return out;
};

/** Why a schedule cannot be saved, or null when it can. */
export const scheduleProblem = (
  cron: string,
  timeZone: string,
  now: number,
  gapMs: number = MIN_GAP_MS,
) => {
  if (Result.isFailure(Cron.parse("0 0 * * *", timeZone))) return `Unknown time zone ${timeZone}`;

  if (parse(cron, timeZone) === null) return "Use a cron expression with five fields";

  const runs = nextRuns(cron, timeZone, now, 8);

  for (let index = 1; index < runs.length; index++) {
    const gap = (runs[index] ?? 0) - (runs[index - 1] ?? 0);

    if (gap < gapMs) return `Runs must be at least ${gapMs / 60_000} minutes apart`;
  }

  return runs.length === 0 ? "This schedule never runs" : null;
};
