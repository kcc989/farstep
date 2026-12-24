import { expect, it } from "vitest";
import * as Doing from "./Doing.ts";

const play = (calls: ReadonlyArray<readonly [string, object]>) => {
  let tasks = Doing.NO_TASKS;
  let doing: string | null = null;

  for (const [name, input] of calls) {
    const next = Doing.step(tasks, name, JSON.stringify(input));

    tasks = next?.tasks ?? tasks;
    doing = next?.doing === undefined ? doing : next.doing;
  }

  return doing;
};

it("knows a single task by the number that its creation gave it", () => {
  const two = [
    ["TaskCreate", { subject: "Read the code" }],
    ["TaskCreate", { subject: "Write the fix" }],
    ["TaskUpdate", { taskId: "2", status: "in_progress" }],
  ] as const;

  expect(play(two)).toBe("Write the fix");
  expect(play([...two, ["TaskUpdate", { taskId: "2", status: "completed" }]])).toBe(null);
});

it("reads the task that runs from a whole list", () => {
  expect(
    play([
      ["TodoWrite", { todos: [{ content: "Fix", activeForm: "Fixing", status: "in_progress" }] }],
    ]),
  ).toBe("Fixing");
  expect(
    play([
      [
        "update_plan",
        {
          plan: [
            { step: "Read", status: "completed" },
            { step: "Test", status: "in_progress" },
          ],
        },
      ],
    ]),
  ).toBe("Test");
});
