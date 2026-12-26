import { expect, it } from "vitest";
import { levelOf, resolveControls } from "./Controls.ts";

it("keeps a rule that was saved under a tool's old name", () => {
  const { rules } = resolveControls({ rules: { mcp__project__thread_start: "deny" } });

  expect(rules).toMatchObject({ mcp__project__start_thread: "deny" });
});

it("names the level that runs: the chosen one, the next lower one, or the model's usual one", () => {
  const levels = { efforts: ["low", "medium", "high", "max"], usual: "high" } as const;

  expect(levelOf(levels, "max")).toBe("max");
  expect(levelOf(levels, "xhigh")).toBe("high");
  expect(levelOf(levels, "off")).toBe("low");
  expect(levelOf(levels, null)).toBe("high");
  expect(levelOf(undefined, null)).toBe("medium");
  expect(levelOf({ efforts: [] }, "high")).toBeNull();
});
