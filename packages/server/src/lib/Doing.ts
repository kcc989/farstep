import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * The task that an agent works on, for the lists of threads. It comes from the calls that keep the
 * agent's task list, one call at a time: the transcript of a long thread is too much to read again.
 * The web app reads the whole list from the same calls (`ui/Tasks.ts`).
 */

export const Tasks = Schema.Struct({
  /** Claude Code numbers its tasks from 1. */
  count: Schema.Number,
  /** The single tasks that are not done, by number. */
  open: Schema.Record(Schema.String, Schema.String),
});

export type Tasks = typeof Tasks.Type;

export const NO_TASKS: Tasks = { count: 0, open: {} };

const OPEN_LIMIT = 50;

const TITLE_LIMIT = 200;

const Item = Schema.Struct({
  content: Schema.optionalKey(Schema.String),
  activeForm: Schema.optionalKey(Schema.String),
  step: Schema.optionalKey(Schema.String),
  status: Schema.String,
});

const List = Schema.fromJsonString(
  Schema.Struct({
    todos: Schema.optionalKey(Schema.Array(Item)),
    plan: Schema.optionalKey(Schema.Array(Item)),
  }),
);

export const Created = Schema.fromJsonString(Schema.Struct({ subject: Schema.String }));

export const Updated = Schema.fromJsonString(
  Schema.Struct({
    taskId: Schema.String,
    status: Schema.optional(Schema.String),
    subject: Schema.optional(Schema.String),
  }),
);

/** The whole list, from a call that writes all of it. Null: the call does not say. */
export const listIn = (input: string) =>
  Option.map(Schema.decodeUnknownOption(List)(input), (list) =>
    [...(list.todos ?? []), ...(list.plan ?? [])].flatMap((item) => {
      const title = item.content ?? item.step ?? item.activeForm;

      return title === undefined ? [] : [{ title: cut(title), status: item.status }];
    }),
  ).pipe(Option.getOrNull);

const cut = (title: string) => title.slice(0, TITLE_LIMIT);

export interface Step {
  readonly tasks: Tasks;
  /** What the agent does now. Null: nothing on the list. Undefined: the call does not say. */
  readonly doing: string | null | undefined;
}

const CALLS = new Set(["TodoWrite", "update_plan", "TaskCreate", "TaskUpdate"]);

export const isAbout = (name: string) => CALLS.has(name);

/** Null: the call says nothing about the task list. */
export const step = (tasks: Tasks, name: string, input: string): Step | null => {
  if (name === "TodoWrite" || name === "update_plan") {
    const list = Option.getOrNull(Schema.decodeUnknownOption(List)(input));

    if (list === null) return null;

    const now = [...(list.todos ?? []), ...(list.plan ?? [])].find(
      (item) => item.status === "in_progress",
    );

    const title = now?.activeForm ?? now?.content ?? now?.step;

    return { tasks, doing: title === undefined ? null : cut(title) };
  }

  if (name === "TaskCreate") {
    const count = tasks.count + 1;
    const made = Option.getOrNull(Schema.decodeUnknownOption(Created)(input));

    const open =
      made === null || Object.keys(tasks.open).length >= OPEN_LIMIT
        ? tasks.open
        : { ...tasks.open, [count]: cut(made.subject) };

    return { tasks: { count, open }, doing: undefined };
  }

  if (name !== "TaskUpdate") return null;

  const change = Option.getOrNull(Schema.decodeUnknownOption(Updated)(input));
  const known = change === null ? undefined : tasks.open[change.taskId];

  if (change === null || known === undefined) return null;

  const title = change.subject === undefined ? known : cut(change.subject);

  if (change.status === "completed" || change.status === "deleted") {
    const { [change.taskId]: _done, ...open } = tasks.open;

    return { tasks: { ...tasks, open }, doing: null };
  }

  return {
    tasks: { ...tasks, open: { ...tasks.open, [change.taskId]: title } },
    doing: change.status === "in_progress" ? title : undefined,
  };
};
