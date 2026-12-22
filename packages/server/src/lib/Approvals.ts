import {
  ALWAYS_ASKED,
  decide,
  PLAN_KEY,
  PROXY_KEYS,
  mcpToolKey,
  ruleFor,
  type EffectiveControls,
  type PermissionMode,
} from "@farstep/contract/Controls";
import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { RuntimeContext } from "alchemy";
import type * as Kv from "./Kv.ts";
import { CARDS_SERVER } from "@farstep/contract/Card";
import * as ArtifactsMcp from "./ArtifactsMcp.ts";
import * as FilesMcp from "./FilesMcp.ts";
import * as ProjectMcp from "./ProjectMcp.ts";
import { CODE_KEY } from "./CodeMode.ts";
import { MEMORY_SERVER } from "./Memory.ts";

/**
 * Tool approvals. A call that the chat's controls say to ask about does not wait:
 * the agent gets a "denied, asked the owner" result and ends its turn. When the owner
 * answers, the thread queues a short message and the agent calls the tool again,
 * which a grant then lets through. Nothing is held open, so eviction loses nothing.
 */

const PendingApproval = Schema.Struct({
  approvalId: Schema.String,
  tool: Schema.String,
  input: Schema.String,
});

/** Grants the owner gave in this chat: tools allowed from now on, and single calls. */
export const Grants = Schema.Struct({
  always: Schema.Array(Schema.String),
  once: Schema.Array(Schema.String),
});

export type Grants = typeof Grants.Type;

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly message: string };

export type Decision = "once" | "always" | "deny";

/** How much of a call's input is kept for the question. A plan is read as a whole. */
const INPUT_LIMIT = 4000;

const PLAN_LIMIT = 40_000;

/** Questions of one chat that may wait for the owner before `approve` adds no more. */
const OPEN_LIMIT = 5;

const ALLOW: Verdict = { ok: true };

const refuse = (message: string): Verdict => ({ ok: false, message });

/** The thread's own MCP servers: always on, never asked about. */
const INTERNAL = new Set([MEMORY_SERVER, CARDS_SERVER, "farstep"]);

/** Farstep's own tools that change nothing. */
const READ_TOOLS: ReadonlyArray<string> = [
  ...FilesMcp.READ_TOOLS,
  ...ArtifactsMcp.READ_TOOLS,
  ...ProjectMcp.READ_TOOLS,
];

/** Claude Code's name of the tool that runs a program (code mode). */
const RUN_PROGRAM = "mcp__farstep__run_program";

/** A controls key, and whether the tool changes nothing. */
export interface ToolKey {
  readonly key: string;
  readonly readOnly: boolean;
}

/** Claude Code's tool name as a controls key. */
export const claudeKey = (name: string): ToolKey => {
  if (name === "Bash" || name === "BashOutput" || name === "KillShell")
    return { key: "bash", readOnly: false };

  if (name === "Edit" || name === "Write" || name === "MultiEdit" || name === "NotebookEdit")
    return { key: "edit", readOnly: false };

  if (name === "Read" || name === "Grep" || name === "Glob" || name === "LS")
    return { key: "read", readOnly: true };

  // Leaving plan mode means starting to change things: in plan mode the owner decides that.
  if (name === "ExitPlanMode") return { key: PLAN_KEY, readOnly: false };

  if (name === "WebSearch") return { key: "web_search", readOnly: false };

  if (name === "WebFetch") return { key: "web_fetch", readOnly: false };

  // A program changes nothing itself; each call that it makes comes through the gate.
  if (name === RUN_PROGRAM) return { key: CODE_KEY, readOnly: true };

  if (name.startsWith("mcp__")) return { key: name, readOnly: false };

  // Planning and bookkeeping tools (TodoWrite, Task, Skill, ExitPlanMode, …) change no files.
  return { key: name, readOnly: true };
};

/** Claude Code's tools for each built-in controls key. */
const CLAUDE_TOOLS = new Map<string, ReadonlyArray<string>>([
  ["bash", ["Bash"]],
  ["edit", ["Edit", "Write", "MultiEdit", "NotebookEdit"]],
  ["read", ["Read", "Grep", "Glob"]],
  ["web_search", ["WebSearch"]],
  ["web_fetch", ["WebFetch"]],
  [CODE_KEY, [RUN_PROGRAM]],
]);

/**
 * Claude Code permission settings for these controls. Deny rules go to
 * `--disallowedTools` (a bare name removes the tool); everything that needs a
 * decision goes to Farstep's permission tool, which applies `decide`.
 */
export const claudeArgs = (
  controls: EffectiveControls,
  servers: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const denied = new Set<string>();

  if (!controls.webSearch) {
    denied.add("WebSearch");
    denied.add("WebFetch");
  }

  if (!controls.skills) denied.add("Skill");

  for (const [name, on] of Object.entries(controls.skill))
    if (!on && controls.skills) denied.add(`Skill(skill:${name})`);

  // GitHub and Linear rules are the proxies' to enforce; no CLI tool has those names.
  const rules = Object.entries(controls.rules).filter(([key]) => !PROXY_KEYS.includes(key));

  for (const [key, rule] of rules) {
    if (rule !== "deny") continue;

    for (const name of CLAUDE_TOOLS.get(key) ?? [key]) denied.add(name);
  }

  for (const server of servers)
    if (ruleFor(controls, `mcp__${server}`) === "deny") denied.add(`${mcpToolKey(server, "")}*`);

  const anyAsk = rules.some(([, rule]) => rule === "ask");

  // Unattended and nothing to ask about: the CLI runs as before, minus the denied tools.
  const mode =
    controls.mode === "plan"
      ? "plan"
      : controls.mode === "auto" && !anyAsk
        ? "bypassPermissions"
        : controls.mode === "acceptEdits"
          ? "acceptEdits"
          : "default";

  return [
    "--permission-mode",
    mode,
    ...(mode === "bypassPermissions"
      ? []
      : [
          "--permission-prompt-tool",
          "mcp__farstep__permit",
          "--allowedTools",
          "mcp__memory__*",
          ...READ_TOOLS,
        ]),
    ...(denied.size === 0 ? [] : ["--disallowedTools", ...denied]),
  ];
};

export interface Deps {
  readonly kv: Effect.Success<typeof Kv.make>;
  readonly controls: Effect.Effect<EffectiveControls, never, RuntimeContext>;
  readonly grants: Effect.Effect<Grants, never, RuntimeContext>;
  readonly saveGrants: (grants: Grants) => Effect.Effect<void, never, RuntimeContext>;
  /** Set the chat's permission mode: an approved plan leaves plan mode. */
  readonly setMode: (mode: PermissionMode) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly append: (entry: Entry) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Queue a message for the agent, shown as `shown`. */
  readonly enqueue: (
    requestId: string,
    text: string,
    shown: Entry,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

const key = (approvalId: string) => `appr:${approvalId}`;

export const make = (deps: Deps) => {
  // One at a time: two calls of one program must not both use a single approval.
  const lock = Semaphore.makeUnsafe(1);

  /** Programs (code mode) with a question to the owner. One loop must not ask fifty times. */
  const waiting = new Set<string>();

  /** File the question for the owner, and tell the agent to wait for the answer. */
  const ask = (tool: string, input: string, limit: number) =>
    Effect.gen(function* () {
      const approvalId = crypto.randomUUID();
      const shown = input.slice(0, limit);

      yield* deps.kv.put(PendingApproval, key(approvalId), { approvalId, tool, input: shown });
      yield* deps.append(
        Entry.cases.Approval.make({ id: "", at: 0, approvalId, tool, input: shown }),
      );

      return refuse(
        "This call needs the owner's approval, and they have been asked. Do not retry it now: end your turn with one short line saying what you are waiting for. Their answer arrives as your next message.",
      );
    });

  /**
   * Whether one call may run now. An "ask" files an Approval and refuses this call. `program`
   * names the program that makes the call, if one does: each asks the owner once.
   */
  const gate = (tool: string, input: string, readOnly: boolean, program?: string) =>
    Effect.gen(function* () {
      const server = /^mcp__(.+?)__/.exec(tool)?.[1];

      if (server !== undefined && INTERNAL.has(server)) return ALLOW;

      if (READ_TOOLS.includes(tool)) return ALLOW;

      const controls = yield* deps.controls;
      const grants = yield* deps.grants;

      // The tool itself asks the owner (`approve`), with what it found out about the call.
      if (ALWAYS_ASKED.includes(tool)) {
        const off = refusal(controls, tool, readOnly);

        return off === null ? ALLOW : refuse(off);
      }

      // Outside plan mode there is nothing to approve: the agent goes on.
      if (tool === PLAN_KEY)
        return controls.mode === "plan" ? yield* ask(tool, input, PLAN_LIMIT) : ALLOW;

      if (grants.always.includes(tool) && ruleFor(controls, tool) !== "deny") {
        return controls.mode === "plan" && !readOnly ? refuse(denyText(tool, "plan")) : ALLOW;
      }

      const verdict = decide(controls, tool, readOnly);

      if (verdict === "allow") return ALLOW;

      if (verdict === "deny")
        return refuse(denyText(tool, controls.mode === "plan" ? "plan" : "off"));

      const single = `${tool}|${input}`;

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({
          ...grants,
          once: grants.once.filter((item) => item !== single),
        });

        return ALLOW;
      }

      if (program !== undefined) {
        if (waiting.has(program)) return refuse(ONE_QUESTION);

        waiting.add(program);
      }

      return yield* ask(tool, input, INPUT_LIMIT);
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /**
   * Ask the owner about a tool in ALWAYS_ASKED, in every mode and for every provider. One
   * yes is good for one call with exactly this input.
   */
  const approve = (tool: string, input: string) =>
    Effect.gen(function* () {
      const off = refusal(yield* deps.controls, tool, false);

      if (off !== null) return refuse(off);

      if (input.length > PLAN_LIMIT) return refuse("This is too long for the owner to review.");

      const grants = yield* deps.grants;
      const single = `${tool}|${input}`;

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({ ...grants, once: grants.once.filter((item) => item !== single) });

        return ALLOW;
      }

      const waits = (yield* deps.kv.list(PendingApproval, "appr:")).map(([, item]) => item);

      if (waits.some((item) => item.tool === tool && item.input === input))
        return refuse(
          "The owner has this question already. End your turn; the answer arrives as your next message.",
        );

      if (waits.length >= OPEN_LIMIT)
        return refuse(
          "The owner has several open questions from this chat. End your turn and wait.",
        );

      return yield* ask(tool, input, PLAN_LIMIT);
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  const answer = (approvalId: string, given: Decision, reason = "") =>
    Effect.gen(function* () {
      const stored = yield* deps.kv.get(PendingApproval, key(approvalId));

      if (Option.isNone(stored)) return;

      const pending = stored.value;

      const decision =
        given === "always" && ALWAYS_ASKED.includes(pending.tool) ? ("once" as const) : given;

      yield* deps.kv.remove(key(approvalId));

      if (pending.tool === PLAN_KEY) {
        if (decision !== "deny") yield* deps.setMode(decision === "always" ? "acceptEdits" : "ask");

        return yield* deps.enqueue(
          `appr-${approvalId}`,
          planAnswer(decision, reason),
          Entry.cases.ApprovalDone.make({ id: "", at: 0, approvalId, decision }),
        );
      }

      const grants = yield* deps.grants;

      if (decision === "once")
        yield* deps.saveGrants({
          ...grants,
          once: [...grants.once, `${pending.tool}|${pending.input}`],
        });

      if (decision === "always" && !grants.always.includes(pending.tool))
        yield* deps.saveGrants({ ...grants, always: [...grants.always, pending.tool] });

      const text =
        decision === "deny"
          ? `The owner denied the ${pending.tool} call. Do not call it again with that input; ${reason.trim() === "" ? "go on another way, or ask the owner." : `the owner says: ${reason.trim()}`}`
          : `The owner approved the ${pending.tool} call${decision === "always" ? ", and every later call of it in this chat" : ""}. Run it again now with the same input and go on with the task.`;

      yield* deps.enqueue(
        `appr-${approvalId}`,
        text,
        Entry.cases.ApprovalDone.make({ id: "", at: 0, approvalId, decision }),
      );
    }).pipe(Effect.orDie);

  const open = deps.kv.list(PendingApproval, "appr:").pipe(
    Effect.map((rows) => rows.length),
    Effect.orDie,
  );

  return { gate, approve, answer, open };
};

const ONE_QUESTION =
  "This call needs the owner's approval too, but they already have a question about another call of this program. End your turn and wait for that answer, then run a program for the calls that are left.";

/** What the agent hears about its plan. */
const planAnswer = (decision: Decision, reason: string) => {
  if (decision !== "deny")
    return "The owner approved your plan, and plan mode is off. Start the work now and follow the plan.";

  return reason.trim() === ""
    ? "The owner wants a different plan. Ask what to change, or read more and present a new plan."
    : `The owner wants changes to the plan: ${reason.trim()}\n\nChange the plan and present it again.`;
};

/** Why the controls turn a tool off, or null. Asking is not turning off. */
export const refusal = (controls: EffectiveControls, tool: string, readOnly: boolean) =>
  decide(controls, tool, readOnly) === "deny"
    ? denyText(tool, controls.mode === "plan" ? "plan" : "off")
    : null;

const denyText = (tool: string, why: "plan" | "off") =>
  why === "plan"
    ? `${tool} is not available: this chat is in plan mode (read-only). Read and plan, then end your turn with the plan for the owner.`
    : `${tool} is turned off for this chat by the owner's controls. Do not try to get around it; go on without it, or ask the owner.`;
