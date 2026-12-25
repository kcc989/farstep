import { expect, it } from "vitest";
import { resolveControls } from "./Controls.ts";

it("keeps a rule that was saved under a tool's old name", () => {
  const { rules } = resolveControls({ rules: { mcp__project__thread_start: "deny" } });

  expect(rules).toMatchObject({ mcp__project__start_thread: "deny" });
});
