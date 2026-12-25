import { expect, it } from "vitest";
import * as Asks from "./Asks.ts";

const approval = (tool: string, input: string) => Asks.ofApproval({ approvalId: "a", tool, input });

const bash = (command: string) => approval("bash", JSON.stringify({ command }));

it("lets the person allow a call away from its thread only when all of it can be read", () => {
  expect(bash("rm -rf dist")).toMatchObject({ detail: "rm -rf dist", whole: true });
  expect(bash(`echo ${"a".repeat(400)}; rm -rf /`).whole).toBe(false);
  expect(approval("plan", JSON.stringify({ plan: "Do it" })).whole).toBe(false);
  expect(approval("mcp__project__merge_grant", "{}").whole).toBe(false);
});

it("does not hide the other fields of a call that is not a shell command", () => {
  const input = JSON.stringify({ command: "look", target: "production" });

  expect(approval("mcp__ops__run", input).detail).toContain("production");
});
