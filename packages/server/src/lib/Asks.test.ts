import { expect, it } from "vitest";
import { cardOf, settingsCard } from "./ApprovalCards.ts";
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

const listed = (
  tool: string,
  input: string,
  card = cardOf({ tool, input, stopped: false, page: false }),
) => Asks.ofApproval({ approvalId: "a", tool, input, card });

it("lists a call with a card in words, never with its raw input", () => {
  const nested = listed("mcp__ops__run", JSON.stringify({ target: { name: "production" } }));

  expect(nested).toMatchObject({ detail: null, whole: false });

  const setupScript = "echo a\n".repeat(100);

  const settings = listed(
    "mcp__project__settings_update",
    JSON.stringify({ environment: "Main", setupScript }),
    settingsCard({ name: "Main", setupScript: "" }, { setupScript }, "Threads start sooner."),
  );

  expect(settings).toMatchObject({ detail: null, whole: false, card: { code: null } });
  expect(JSON.stringify(settings)).not.toContain("echo a");

  // With no words of the agent, the start of the command is all there is to go by.
  const command = `echo ${"a".repeat(400)}`;

  expect(listed("bash", JSON.stringify({ command })).card?.code).toBe(command.slice(0, 300));

  // The command is short, but the call sets more than the card says.
  expect(listed("bash", '{"command":"ls","options":{"root":true}}').whole).toBe(false);
});

const ask = (options: ReadonlyArray<string>) =>
  Asks.ofQuestion({ inputId: "ask:1", question: "Where?", options });

it("offers the options of a question, and none when they do not fit", () => {
  expect(ask(["R2", "D1"])).toMatchObject({ options: ["R2", "D1"], whole: true });
  expect(ask([])).toMatchObject({ options: [], whole: false });
  expect(ask(["a", "b", "c", "d", "e"])).toMatchObject({ options: [], whole: false });
});
