import { Entry } from "@farstep/contract/Thread";
import type * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { tasksOf } from "./Tasks.ts";

const user = Entry.cases.User.make({ id: "1", at: 0, text: "go" });

const call = (name: string, input: Schema.Json) =>
  Entry.cases.ToolCall.make({
    id: "2",
    at: 0,
    callId: "c",
    name,
    input: JSON.stringify(input),
  });

test("the task list is read from each agent's own tool", () => {
  expect(
    tasksOf([
      user,
      call("TodoWrite", {
        todos: [
          { content: "Read", status: "completed", activeForm: "Reading" },
          { content: "Write", status: "in_progress", activeForm: "Writing" },
        ],
      }),
    ]),
  ).toEqual([
    { title: "Read", state: "done" },
    { title: "Writing", state: "working" },
  ]);

  expect(
    tasksOf([
      call("TaskCreate", { subject: "Read" }),
      call("TaskCreate", { subject: "Write" }),
      user,
      call("TaskUpdate", { taskId: "1", status: "completed" }),
      call("TaskUpdate", { taskId: "2", status: "in_progress" }),
    ]),
  ).toEqual([
    { title: "Read", state: "done" },
    { title: "Write", state: "working" },
  ]);

  // A plan from before the owner's last message is old.
  expect(
    tasksOf([call("update_plan", { plan: [{ step: "Read", status: "pending" }] }), user]),
  ).toEqual([]);
});
