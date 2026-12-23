import {
  ALWAYS_ASKED,
  decide,
  PLAN_KEY,
  PROXY_KEYS,
  mcpToolKey,
  WORKFLOW_PUSH,
  ruleFor,
  serverOn,
  type EffectiveControls,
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
import { sha256Hex } from "./Crypto.ts";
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
  /** The grant that one yes gives. Missing in a question from before this field. */
  grant: Schema.optionalKey(Schema.String),
  /** The MCP App whose page makes the call. The agent does not wait for this answer. */
  app: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** Whether the page of an MCP App asked, and not the agent. */
const fromPage = (item: typeof PendingApproval.Type) => (item.app ?? null) !== null;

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

/** After this many denials, the page of an MCP App gets no more questions for a while. */
const APP_DENIAL_LIMIT = 3;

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

/** Farstep's own web fetch, as Claude Code names it. */
const WEB_FETCH = `mcp__${ProjectMcp.PROJECT_SERVER}__${ProjectMcp.FETCH_TOOL.name}`;

/** Claude Code's tool name as a controls key. */
export const claudeKey = (name: string): string => {
  if (name === "Bash" || name === "BashOutput" || name === "KillShell") return "bash";

  if (name === "Edit" || name === "Write" || name === "MultiEdit" || name === "NotebookEdit")
    return "edit";

  if (name === "Read" || name === "Grep" || name === "Glob" || name === "LS") return "read";

  if (name === "WebSearch") return "web_search";

  if (name === "WebFetch" || name === WEB_FETCH) return "web_fetch";

  if (name === RUN_PROGRAM) return CODE_KEY;

  return name;
};

/** Claude Code's tools for each built-in controls key. */
const CLAUDE_TOOLS = new Map<string, ReadonlyArray<string>>([
  ["bash", ["Bash"]],
  ["edit", ["Edit", "Write", "MultiEdit", "NotebookEdit"]],
  ["read", ["Read", "Grep", "Glob"]],
  ["web_search", ["WebSearch"]],
  ["web_fetch", [WEB_FETCH]],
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
  // Its fetch leaves from the container, where a page's host would be open to commands too.
  const denied = new Set<string>(["WebFetch"]);

  if (!controls.webSearch) {
    denied.add("WebSearch");
    denied.add(WEB_FETCH);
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

  // With nothing to ask about, the CLI asks no one and runs every tool that is not denied.
  return [
    "--permission-mode",
    anyAsk ? "default" : "bypassPermissions",
    ...(anyAsk
      ? [
          "--permission-prompt-tool",
          "mcp__farstep__permit",
          "--allowedTools",
          "mcp__memory__*",
          ...READ_TOOLS,
        ]
      : []),
    "--disallowedTools",
    ...denied,
  ];
};

export interface Deps {
  readonly kv: Effect.Success<typeof Kv.make>;
  readonly controls: Effect.Effect<EffectiveControls, never, RuntimeContext>;
  readonly grants: Effect.Effect<Grants, never, RuntimeContext>;
  readonly saveGrants: (grants: Grants) => Effect.Effect<void, never, RuntimeContext>;
  readonly append: (entry: Entry) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Queue a message for the agent, shown as `shown`. */
  readonly enqueue: (
    requestId: string,
    text: string,
    shown: Entry,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

const key = (approvalId: string) => `appr:${approvalId}`;

/** What one yes allows: this exact call. A long input goes in as its hash, not cut short. */
const grantFor = (tool: string, input: string) =>
  input.length <= PLAN_LIMIT
    ? Effect.succeed(`${tool}|${input}`)
    : sha256Hex(input).pipe(Effect.map((hash) => `${tool}|sha256:${hash}`));

/** The part of an input that the owner sees, which says so when there is more. */
const shownOf = (input: string, limit: number) =>
  input.length <= limit
    ? input
    : `${input.slice(0, limit)}\n… ${input.length - limit} more characters are not shown.`;

export const make = (deps: Deps) => {
  // One at a time: two calls of one program must not both use a single approval.
  const lock = Semaphore.makeUnsafe(1);

  /** Programs (code mode) with a question to the owner. One loop must not ask fifty times. */
  const waiting = new Set<string>();

  /** How many calls of each MCP App's page the owner denied. */
  const appDenials = new Map<string, number>();

  /** File the question for the owner, and tell the agent to wait for the answer. */
  const ask = (
    tool: string,
    input: string,
    limit: number,
    grant: string,
    app: string | null = null,
  ) =>
    Effect.gen(function* () {
      const approvalId = crypto.randomUUID();
      const shown = shownOf(input, limit);

      yield* deps.kv.put(PendingApproval, key(approvalId), {
        approvalId,
        tool,
        input: shown,
        grant,
        app,
      });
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
  const gate = (tool: string, input: string, program?: string) =>
    Effect.gen(function* () {
      const server = /^mcp__(.+?)__/.exec(tool)?.[1];

      if (server !== undefined && INTERNAL.has(server)) return ALLOW;

      if (READ_TOOLS.includes(tool)) return ALLOW;

      const controls = yield* deps.controls;
      const grants = yield* deps.grants;

      // The tool itself asks the owner (`approve`), with what it found out about the call.
      if (ALWAYS_ASKED.includes(tool)) {
        const off = refusal(controls, tool);

        return off === null ? ALLOW : refuse(off);
      }

      const verdict = decide(controls, tool);

      if (verdict === "deny") return refuse(denyText(tool));

      if (verdict === "allow" || grants.always.includes(tool)) return ALLOW;

      const single = yield* grantFor(tool, input);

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

      return yield* ask(tool, input, INPUT_LIMIT, single);
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /**
   * Ask the owner about a tool in ALWAYS_ASKED, for every provider. One
   * yes is good for one call with exactly this input. With `mayAsk` false only a yes that
   * is there counts: the owner had the question already.
   */
  const approve = (tool: string, input: string, mayAsk = true) =>
    Effect.gen(function* () {
      const off = refusal(yield* deps.controls, tool);

      if (off !== null) return refuse(off);

      if (input.length > PLAN_LIMIT) return refuse("This is too long for the owner to review.");

      const grants = yield* deps.grants;
      const single = yield* grantFor(tool, input);

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({ ...grants, once: grants.once.filter((item) => item !== single) });

        return ALLOW;
      }

      const waits = (yield* deps.kv.list(PendingApproval, "appr:"))
        .map(([, item]) => item)
        .filter((item) => !fromPage(item));

      if (waits.some((item) => item.tool === tool && item.input === input))
        return refuse(
          "The owner has this question already. End your turn; the answer arrives as your next message.",
        );

      if (!mayAsk) return refuse("The owner did not approve it. Ask them in words what to do.");

      if (waits.length >= OPEN_LIMIT)
        return refuse(
          "The owner has several open questions from this chat. End your turn and wait.",
        );

      return yield* ask(tool, input, PLAN_LIMIT, single);
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /**
   * Whether the page of an MCP App may call a tool of its server now, by the same controls as
   * the agent. An "ask" files an Approval and refuses this call; the page calls again after a
   * yes. One question of a page at a time, and its single approvals are not the agent's.
   */
  const gateApp = (app: string, server: string, tool: string, input: string) =>
    Effect.gen(function* () {
      const controls = yield* deps.controls;
      const name = mcpToolKey(server, tool);
      const verdict = decide(controls, name);

      if (!serverOn(controls, server) || verdict === "deny" || ALWAYS_ASKED.includes(name))
        return refuse(`${tool} is turned off in this chat.`);

      const grants = yield* deps.grants;

      if (verdict === "allow" || grants.always.includes(name)) return ALLOW;

      const single = `app:${app}|${yield* grantFor(name, input)}`;

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({ ...grants, once: grants.once.filter((item) => item !== single) });

        return ALLOW;
      }

      if ((appDenials.get(app) ?? 0) >= APP_DENIAL_LIMIT)
        return refuse(`The owner did not allow ${tool}.`);

      const waits = yield* deps.kv.list(PendingApproval, "appr:");

      if (!waits.some(([, item]) => item.app === app))
        yield* ask(name, input, INPUT_LIMIT, single, app);

      return refuse(
        `${tool} needs the owner's approval. The question is in the chat: try again after they allow it.`,
      );
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  const answer = (approvalId: string, given: Decision, reason = "") =>
    Effect.gen(function* () {
      const stored = yield* deps.kv.get(PendingApproval, key(approvalId));

      if (Option.isNone(stored)) return;

      const pending = stored.value;

      const decision =
        given === "always" && ALWAYS_ASKED.includes(pending.tool) ? ("once" as const) : given;

      yield* deps.kv.remove(key(approvalId));

      // A plan that already waited when plan mode was removed.
      if (pending.tool === PLAN_KEY)
        return yield* deps.enqueue(
          `appr-${approvalId}`,
          planAnswer(decision, reason),
          Entry.cases.ApprovalDone.make({ id: "", at: 0, approvalId, decision }),
        );

      const grants = yield* deps.grants;

      if (decision === "once")
        yield* deps.saveGrants({
          ...grants,
          once: [...grants.once, pending.grant ?? `${pending.tool}|${pending.input}`],
        });

      if (decision === "always" && !grants.always.includes(pending.tool))
        yield* deps.saveGrants({ ...grants, always: [...grants.always, pending.tool] });

      const app = pending.app ?? null;

      if (app !== null) {
        if (decision === "deny") appDenials.set(app, (appDenials.get(app) ?? 0) + 1);

        const shown = Entry.cases.ApprovalDone.make({ id: "", at: 0, approvalId, decision });

        // The page calls again by itself. Only words of the owner's are for the agent.
        if (decision !== "deny" || reason.trim() === "") yield* deps.append(shown);
        else
          yield* deps.enqueue(
            `appr-${approvalId}`,
            `The owner denied a ${pending.tool} call that the page of an MCP App wanted to make, not you. The owner says: ${reason.trim()}`,
            shown,
          );

        return;
      }

      const text =
        pending.tool === WORKFLOW_PUSH
          ? workflowAnswer(decision, reason)
          : decision === "deny"
            ? `The owner denied the ${pending.tool} call. Do not call it again with that input; ${reason.trim() === "" ? "go on another way, or ask the owner." : `the owner says: ${reason.trim()}`}`
            : `The owner approved the ${pending.tool} call${decision === "always" ? ", and every later call of it in this chat" : ""}. Run it again now with the same input and go on with the task.`;

      yield* deps.enqueue(
        `appr-${approvalId}`,
        text,
        Entry.cases.ApprovalDone.make({ id: "", at: 0, approvalId, decision }),
      );
    }).pipe(Effect.orDie);

  /** The questions that the agent waits for. */
  const open = deps.kv.list(PendingApproval, "appr:").pipe(
    Effect.map((rows) => rows.filter(([, item]) => !fromPage(item)).length),
    Effect.orDie,
  );

  return { gate, gateApp, approve, answer, open };
};

const ONE_QUESTION =
  "This call needs the owner's approval too, but they already have a question about another call of this program. End your turn and wait for that answer, then run a program for the calls that are left.";

/** What the agent hears about its plan. */
const planAnswer = (decision: Decision, reason: string) => {
  if (decision !== "deny")
    return "The owner approved your plan. Start the work now and follow the plan.";

  return reason.trim() === ""
    ? "The owner wants a different plan. Ask what to change, or read more and present a new plan."
    : `The owner wants changes to the plan: ${reason.trim()}\n\nChange the plan and present it again.`;
};

/** What the agent hears about its push of workflow files. */
const workflowAnswer = (decision: Decision, reason: string) =>
  decision === "deny"
    ? `The owner does not want this push of changed workflow files. ${reason.trim() === "" ? "Take the change to those files out of your commits, or ask the owner." : `They say: ${reason.trim()}`}`
    : "The owner approved the push of the changed workflow files, for exactly that commit. Call change_open now, and commit nothing before it.";

/** Why the controls turn a tool off, or null. Asking is not turning off. */
export const refusal = (controls: EffectiveControls, tool: string) =>
  decide(controls, tool) === "deny" ? denyText(tool) : null;

const denyText = (tool: string) =>
  `${tool} is turned off for this chat by the owner's controls. Do not try to get around it; go on without it, or ask the owner.`;
