import { Entry } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * The agent's own task list, read from the tool calls that keep it. Claude Code sends the
 * whole list (TodoWrite) or one task at a time (TaskCreate, TaskUpdate); Codex and the
 * agents that run in Farstep send the whole list (update_plan).
 */

export interface Task {
  readonly title: string;
  readonly state: "waiting" | "working" | "done";
}

const Todos = Schema.fromJsonString(
  Schema.Struct({
    todos: Schema.Array(
      Schema.Struct({
        content: Schema.String,
        status: Schema.String,
        activeForm: Schema.optional(Schema.String),
      }),
    ),
  }),
);

const Plan = Schema.fromJsonString(
  Schema.Struct({
    plan: Schema.Array(Schema.Struct({ step: Schema.String, status: Schema.String })),
  }),
);

const Created = Schema.fromJsonString(Schema.Struct({ subject: Schema.String }));

const Updated = Schema.fromJsonString(
  Schema.Struct({
    taskId: Schema.String,
    status: Schema.optional(Schema.String),
    subject: Schema.optional(Schema.String),
  }),
);

const stateOf = (status: string): Task["state"] => {
  if (status === "completed" || status === "done") return "done";

  return status === "in_progress" ? "working" : "waiting";
};

type ToolCall = Extract<Entry, { _tag: "ToolCall" }>;

const listOf = (call: ToolCall): ReadonlyArray<Task> | null => {
  if (call.name === "TodoWrite")
    return Option.match(Schema.decodeUnknownOption(Todos)(call.input), {
      onNone: () => null,
      onSome: ({ todos }) =>
        todos.map((todo) => ({
          title: todo.status === "in_progress" ? (todo.activeForm ?? todo.content) : todo.content,
          state: stateOf(todo.status),
        })),
    });

  return Option.match(Schema.decodeUnknownOption(Plan)(call.input), {
    onNone: () => null,
    onSome: ({ plan }) => plan.map((item) => ({ title: item.step, state: stateOf(item.status) })),
  });
};

/** The tasks as they are now, for the turn that runs since the owner's last message. */
export const tasksOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Task> => {
  const from = entries.findLastIndex((entry) => Entry.guards.User(entry));
  let tasks: ReadonlyArray<Task> = [];

  // Single tasks go by the number the tool gave them, over the whole conversation.
  const single = new Map<string, Task>();
  let count = 0;

  for (const [index, entry] of entries.entries()) {
    // A subagent has a list of its own.
    if (!Entry.guards.ToolCall(entry) || entry.parent !== undefined) continue;

    if (entry.name === "TaskCreate") {
      count += 1;

      const title = Option.match(Schema.decodeUnknownOption(Created)(entry.input), {
        onNone: () => "Task",
        onSome: ({ subject }) => subject,
      });

      single.set(String(count), { title, state: "waiting" });
      continue;
    }

    if (entry.name === "TaskUpdate") {
      const change = Option.getOrNull(Schema.decodeUnknownOption(Updated)(entry.input));
      const known = change === null ? undefined : single.get(change.taskId);

      if (change === null || known === undefined) continue;

      if (change.status === "deleted") single.delete(change.taskId);
      else
        single.set(change.taskId, {
          title: change.subject ?? known.title,
          state: change.status === undefined ? known.state : stateOf(change.status),
        });

      continue;
    }

    if (index > from && (entry.name === "TodoWrite" || entry.name === "update_plan"))
      tasks = listOf(entry) ?? tasks;
  }

  if (tasks.length > 0) return tasks;

  const left = [...single.values()];

  // A list that was finished before is not news.
  return left.every((task) => task.state === "done") ? [] : left;
};
