import { AskCard } from "@farstep/contract/Ask";
import {
  ALWAYS_ASKED,
  decide,
  MESSAGE_PROJECT,
  PLAN_KEY,
  PROXY_KEYS,
  mcpToolKey,
  WORKFLOW_PUSH,
  ruleFor,
  serverOn,
  type EffectiveControls,
} from "@farstep/contract/Controls";
import { hostOf } from "@farstep/contract/Web";
import type { ThreadId } from "@farstep/contract/Ids";
import { GRANT_TOOL, GrantRequest } from "@farstep/contract/Merge";
import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { RuntimeContext } from "alchemy";
import * as ApprovalCards from "./ApprovalCards.ts";
import { CALL_LIMIT, type Answered, type Opinion } from "./AutoMode.ts";
import type * as Kv from "./Kv.ts";
import { MergeAsked } from "./MergeQueue.ts";
import { isSafe } from "./SafeCalls.ts";
import type { Over } from "./Settled.ts";
import { CARDS_SERVER } from "@farstep/contract/Card";
import * as ArtifactsMcp from "./ArtifactsMcp.ts";
import { sha256Hex } from "./Crypto.ts";
import * as FilesMcp from "./FilesMcp.ts";
import * as FolderMcp from "./FolderMcp.ts";
import * as ProjectMcp from "./ProjectMcp.ts";
import { CODE_KEY } from "./CodeMode.ts";
import { MEMORY_SERVER } from "./Memory.ts";
import type { Kind } from "./RareTools.ts";

/**
 * Tool approvals. A call that the chat's controls say to ask about does not wait:
 * the agent gets a "denied, asked the owner" result and ends its turn. When the owner
 * answers, the thread queues a short message and the agent calls the tool again,
 * which a grant then lets through. Nothing is held open, so eviction loses nothing.
 *
 * A call with no rule of the owner's is in auto mode: it runs when it is plainly safe
 * (SafeCalls.ts) or when a second model sees no harm in it (AutoMode.ts). Else the owner gets
 * the question, with the model's reason.
 */

const PendingApproval = Schema.Struct({
  approvalId: Schema.String,
  tool: Schema.String,
  input: Schema.String,
  /** The grant that one yes gives. Missing in a question from before this field. */
  grant: Schema.optionalKey(Schema.String),
  /** The MCP App whose page makes the call. The agent does not wait for this answer. */
  app: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Auto mode stopped this call: the whole input, for later calls like it. */
  stopped: Schema.optionalKey(Schema.String),
  /** Why auto mode stopped it. */
  reason: Schema.optionalKey(Schema.String),
  /** The question in plain words. Missing in a question from before this field. */
  card: Schema.optionalKey(AskCard),
  /** The site of the web page that it is about. An "always" opens all its pages. */
  site: Schema.optionalKey(Schema.String),
  /** The change that a yes merges. Farstep then does it, and the agent need not call again. */
  merge: Schema.optionalKey(MergeAsked),
  /** The changes that the same yes merges after that one, in this order. */
  rest: Schema.optionalKey(Schema.Array(MergeAsked)),
  /** A person answered, and Farstep still does what that answer allows. */
  taken: Schema.optionalKey(
    Schema.Struct({ decision: Schema.Literals(["once", "always", "deny"]), at: Schema.Number }),
  ),
});

/** The changes that a yes merges, in order. */
const mergesOf = ({ merge, rest = [] }: typeof PendingApproval.Type) =>
  merge === undefined ? [] : [merge, ...rest];

type ChangeRef = Pick<MergeAsked, "threadId" | "repository">;

const sameChange = (a: ChangeRef, b: ChangeRef) =>
  a.threadId === b.threadId && a.repository === b.repository;

type Cards = ReadonlyArray<typeof PendingApproval.Type>;

const AnsweredCall = Schema.Struct({ tool: Schema.String, input: Schema.String });

/** Whether the page of an MCP App asked, and not the agent. */
const fromPage = (item: typeof PendingApproval.Type) => (item.app ?? null) !== null;

/** Grants the owner gave in this chat: tools allowed from now on, and single calls. */
export const Grants = Schema.Struct({
  always: Schema.Array(Schema.String),
  once: Schema.Array(Schema.String),
  /** Calls that auto mode stopped and the owner allowed from now on, with others like them. */
  alike: Schema.optionalKey(Schema.Array(AnsweredCall)),
  /** Sites whose web pages the owner opened to this chat. */
  sites: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Calls that the owner denied. Auto mode stops another way to the same end. */
  denied: Schema.optionalKey(Schema.Array(AnsweredCall)),
});

export type Grants = typeof Grants.Type;

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly message: string };

export type Decision = "once" | "always" | "deny";

/**
 * How much of a call's input is kept for the question. The person must be able to read all that
 * they say yes to, so it is no less than what auto mode checks.
 */
const SHOWN_LIMIT = CALL_LIMIT;

/** The longest input that an approval is for word for word, and the longest plan. */
const INPUT_LIMIT = 40_000;

/** Questions of one chat that may wait for the owner before `approve` adds no more. */
const OPEN_LIMIT = 5;

/** After this many denials, the page of an MCP App gets no more questions for a while. */
const APP_DENIAL_LIMIT = 3;

/** How many of the owner's answers about calls auto mode reads, and how much of each. */
const ANSWERS_KEPT = 20;

const ANSWER_LIMIT = 2000;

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

/** The question for a time in which changes merge without one. */
const MERGE_GRANT = `mcp__${ProjectMcp.PROJECT_SERVER}__${GRANT_TOOL}`;

const GrantInput = Schema.fromJsonString(GrantRequest);

/** Claude Code's name of the tool that runs a program (code mode). */
const RUN_PROGRAM = "mcp__farstep__run_program";

/** The controls key of reading a web page. */
const PAGE_KEY = "web_fetch";

/** Farstep's own web fetch, as Claude Code names it. */
const WEB_FETCH = `mcp__${ProjectMcp.PROJECT_SERVER}__${ProjectMcp.FETCH_TOOL.name}`;

/**
 * Tools of Claude Code that need its own app. In a workspace they do nothing: nobody sees the
 * question or the findings, and the process is not there when the alarm rings. Farstep has
 * `ask_owner`, `wake_me` and automations for the same. Their definitions are 12 KB of each call.
 */
const NOT_HERE: ReadonlyArray<string> = [
  "AskUserQuestion",
  "CronCreate",
  "CronDelete",
  "CronList",
  "ListAgents",
  "ReportFindings",
  "ScheduleWakeup",
];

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
  kind: Kind,
): ReadonlyArray<string> => {
  // Its fetch leaves from the container, where a page's host would be open to commands too.
  const denied = new Set<string>(["WebFetch", ...NOT_HERE]);

  // The project chat does no work itself: threads do.
  if (kind === "orchestrator") denied.add("Workflow");

  if (!controls.webSearch) {
    denied.add("WebSearch");
    denied.add(WEB_FETCH);
  }

  // The files and commands are on the person's Mac. `Read` stays, for what comes with a message.
  if (servers.includes(FolderMcp.FOLDER_SERVER))
    for (const name of [
      ...(CLAUDE_TOOLS.get("bash") ?? []),
      ...(CLAUDE_TOOLS.get("edit") ?? []),
      "Grep",
      "Glob",
    ])
      denied.add(name);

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

  // The CLI runs what only reads by itself, and asks Farstep about the rest. Its own auto mode is
  // not used: see docs/auto-mode.md.
  return [
    "--permission-mode",
    "default",
    "--permission-prompt-tool",
    "mcp__farstep__permit",
    "--allowedTools",
    "mcp__memory__*",
    ...READ_TOOLS,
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
  /** What auto mode thinks of a call that is not plainly safe. */
  readonly judge: (
    tool: string,
    input: string,
    answers: {
      readonly allowed: ReadonlyArray<Answered>;
      readonly denied: ReadonlyArray<Answered>;
    },
    /** The MCP App whose page makes the call, and not the agent. */
    app?: string,
  ) => Effect.Effect<Opinion, never, RuntimeContext>;
  /**
   * Nobody answers questions in this chat (a review agent). Its Allow is Farstep's choice and
   * not a person's, so auto mode checks these calls too, and a stop is final.
   */
  readonly unattended: Effect.Effect<boolean, never, RuntimeContext>;
  /** Queue a message for the agent, shown as `shown`. */
  readonly enqueue: (
    requestId: string,
    text: string,
    shown: Entry,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

/** The same text for the same input, whatever the order of its fields. */
const inOrder = (input: string) =>
  Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(input), {
    onNone: () => input,
    onSome: (value) =>
      JSON.stringify(value, (_key, part: Schema.Json) =>
        Predicate.isObject(part)
          ? Object.fromEntries(Object.entries(part).toSorted(([a], [b]) => (a < b ? -1 : 1)))
          : part,
      ),
  });

/** Claude Code writes `_` for each other character in the name of a tool, such as a dot. */
const callOf = (tool: string, input: string) =>
  `${tool.replaceAll(/[^\w-]/g, "_")}|${inOrder(input)}`;

/** How long a call may take from the yes to the server, and how many may be on their way. */
const PERMIT_MS = 60_000;
const PERMITS_KEPT = 50;

/**
 * Calls that a CLI asked about and may make now, each one time. The CLI calls the server after
 * the yes, and the server must know that call from one that nobody asked about.
 */
export const permits = (now: () => number = Date.now) => {
  let open: ReadonlyArray<{ readonly call: string; readonly until: number }> = [];

  return {
    add: (tool: string, input: string) => {
      open = [...open, { call: callOf(tool, input), until: now() + PERMIT_MS }].slice(
        -PERMITS_KEPT,
      );
    },
    /** Whether this call had a yes, which is then used up. */
    take: (tool: string, input: string) => {
      const call = callOf(tool, input);

      open = open.filter((item) => item.until > now());

      const at = open.findIndex((item) => item.call === call);

      if (at === -1) return false;

      open = open.toSpliced(at, 1);

      return true;
    },
  };
};

/** After this time an answer that did not end was cut off, and another one can take its place. */
const TAKEN_MS = 60_000;

const key = (approvalId: string) => `appr:${approvalId}`;

const noteOf = (input: string) => input.slice(0, ANSWER_LIMIT);

/** How often the owner denied this call. */
const noesTo = ({ denied = [] }: Grants, tool: string, input: string) =>
  denied.filter((item) => item.tool === tool && item.input === noteOf(input)).length;

const noted = (list: ReadonlyArray<Answered> | undefined, tool: string, input: string) =>
  [...(list ?? []), { tool, input: noteOf(input) }].slice(-ANSWERS_KEPT);

/** What one yes allows: this exact call. A long input goes in as its hash, not cut short. */
const grantFor = (tool: string, input: string) =>
  input.length <= INPUT_LIMIT
    ? Effect.succeed(`${tool}|${input}`)
    : sha256Hex(input).pipe(Effect.map((hash) => `${tool}|sha256:${hash}`));

/** The part of an input that the owner sees, which says so when there is more. */
const shownOf = (input: string) =>
  input.length <= SHOWN_LIMIT
    ? input
    : `${input.slice(0, SHOWN_LIMIT)}\n… ${input.length - SHOWN_LIMIT} more characters are not shown.`;

/** What one yes to the page of an MCP App allows. Not good for a call of the agent. */
const appGrant = (app: string, name: string, input: string) =>
  Effect.map(grantFor(name, input), (grant) => `app:${app}|${grant}`);

export const make = (deps: Deps) => {
  // One at a time: two calls of one program must not both use a single approval.
  const lock = Semaphore.makeUnsafe(1);

  /** Programs (code mode) with a question to the owner. One loop must not ask fifty times. */
  const waiting = new Set<string>();

  /** Calls that no model answered about once. The agent tries again before the owner is asked. */
  const unanswered = new Set<string>();

  /** How many calls of each MCP App's page the owner denied. */
  const appDenials = new Map<string, number>();

  /** The questions that wait for the owner and that the agent, not a page, asked. */
  const waits = deps.kv
    .list(PendingApproval, "appr:")
    .pipe(Effect.map((rows) => rows.map(([, item]) => item).filter((item) => !fromPage(item))));

  /** Close these questions with no answer. The agent gets a turn only for one that tells it something. */
  const closeCards = (over: ReadonlyArray<Over>) =>
    Effect.gen(function* () {
      for (const { done, how, id, tell } of over) {
        if (Option.isNone(yield* deps.kv.get(PendingApproval, key(id)))) continue;

        const closed = Entry.cases.ApprovalDone.make({
          id: "",
          at: 0,
          approvalId: id,
          decision: done ? "once" : "deny",
          withdrawn: true,
          over: how,
        });

        yield* deps.kv.remove(key(id));
        yield* tell === null ? deps.append(closed) : deps.enqueue(`appr-${id}`, tell, closed);
      }
    });

  /** File the question for the owner, and tell the agent to wait for the answer. */
  const ask = (
    tool: string,
    input: string,
    grant: string,
    app: string | null = null,
    reason: string | null = null,
    about?: AskCard,
    merges: ReadonlyArray<MergeAsked> = [],
    site?: string,
  ) =>
    Effect.gen(function* () {
      const approvalId = crypto.randomUUID();
      const shown = shownOf(input);

      const whole =
        about ??
        ApprovalCards.cardOf({ tool, input, stopped: reason !== null, page: app !== null });

      const card = { ...whole, code: whole.code === null ? null : shownOf(whole.code) };

      const asked = {
        approvalId,
        tool,
        input: shown,
        grant,
        app,
        card,
        ...(site === undefined ? undefined : { site }),
      };

      const [merge, ...rest] = merges;

      const pending =
        merge === undefined
          ? asked
          : { ...asked, merge, ...(rest.length === 0 ? undefined : { rest }) };

      const entry = { id: "", at: 0, approvalId, tool, input: shown, card };

      // The change moved on since an older card: only the newest one can still be answered.
      if (merge !== undefined)
        yield* closeCards(
          (yield* waits).flatMap((item) =>
            mergesOf(item).some((one) => merges.some((other) => sameChange(one, other)))
              ? [{ id: item.approvalId, done: false, how: "A newer card asks this.", tell: null }]
              : [],
          ),
        );

      yield* deps.kv.put(
        PendingApproval,
        key(approvalId),
        reason === null ? pending : { ...pending, stopped: input.slice(0, ANSWER_LIMIT), reason },
      );
      yield* deps.append(Entry.cases.Approval.make(reason === null ? entry : { ...entry, reason }));

      return refuse(
        `The owner has a card with this question, and it shows them what the call does. Do not retry it now: end your turn. ${NOT_TWICE} Their answer arrives as your next message.`,
      );
    });

  /** Auto mode stopped a call: the owner can still allow it, and the agent hears why. */
  const stop = (
    tool: string,
    input: string,
    reason: string,
    program?: string,
    page?: { readonly card: AskCard; readonly site: string },
  ) =>
    Effect.gen(function* () {
      const why = `Auto mode stopped this call. ${reason}`;

      if (yield* deps.unattended)
        return refuse(`${why} Nobody can allow it here. Go on without it, and say so at the end.`);

      const grant = yield* grantFor(tool, input);
      const open = yield* waits;

      if (open.some((item) => item.grant === grant))
        return refuse(`${why} The owner has this question already. ${AFTER_STOP}`);

      if (open.length >= OPEN_LIMIT)
        return refuse(
          `${why} The owner has several open questions from this chat, so this one was not asked. ${AFTER_STOP}`,
        );

      if (program !== undefined) {
        if (waiting.has(program)) return refuse(ONE_QUESTION);

        waiting.add(program);
      }

      yield* ask(tool, input, grant, null, reason, page?.card, [], page?.site);

      return refuse(`${why} The owner has been asked and can allow it. ${AFTER_STOP}`);
    });

  /**
   * For a call that goes to a model: looks later if a person answered the question about it while
   * the model read it. What the model says is then older than that answer.
   */
  const answers = (
    tool: string,
    input: string,
    single: string,
    cards: Effect.Effect<Cards, never, RuntimeContext>,
  ) =>
    Effect.gen(function* () {
      const before = yield* cards;
      const saidNo = noesTo(yield* deps.grants, tool, input);

      return Effect.gen(function* () {
        const grants = yield* deps.grants;
        const open = new Set((yield* cards).map(({ approvalId }) => approvalId));

        return (
          grants.once.includes(single) ||
          noesTo(grants, tool, input) > saidNo ||
          before.some(({ approvalId }) => !open.has(approvalId))
        );
      });
    });

  /**
   * Whether one call may run now. An "ask" files an Approval and refuses this call. `program`
   * names the program that makes the call, if one does: each asks the owner once.
   */
  const gate = (tool: string, input: string, program?: string) =>
    Effect.gen(function* () {
      const ruled = yield* byRule(tool, input, program);

      if (ruled !== null) return ruled;

      if (isSafe(FolderMcp.keyOf(tool), input)) return ALLOW;

      return yield* judged(tool, input, ruledNow(tool, input, program), (reason) =>
        stop(tool, input, reason, program),
      );
    });

  /** Have auto mode judge a call that the owner's rules, `ruled`, say nothing about. */
  const judged = (
    tool: string,
    input: string,
    ruled: ReturnType<typeof ruledNow>,
    onStop: (reason: string) => ReturnType<typeof stop>,
  ) =>
    Effect.gen(function* () {
      // Outside the lock: calls that run side by side are judged side by side.
      const { alike = [], denied = [] } = yield* deps.grants;
      const single = yield* grantFor(tool, input).pipe(Effect.orDie);

      const isAnswered = yield* answers(
        tool,
        input,
        single,
        waits.pipe(
          Effect.map((items) => items.filter((item) => item.grant === single)),
          Effect.orDie,
        ),
      );

      const opinion = yield* deps.judge(tool, input, { allowed: alike, denied });

      return yield* Effect.gen(function* () {
        if (yield* isAnswered) return refuse(ANSWERED);

        // The owner can have changed the rules too.
        const now = yield* ruled;

        if (now !== null) return now;

        if (opinion.kind === "run") {
          // The owner may still have the question about an earlier try of this call.
          yield* takeBack((item) => item.grant === single);

          return ALLOW;
        }

        if (opinion.kind === "long") return refuse(TOO_LONG);

        if (opinion.kind === "unsure" && !unanswered.delete(single)) {
          unanswered.add(single);

          return refuse(NO_ANSWER);
        }

        return yield* onStop(opinion.reason);
      }).pipe(Effect.orDie, Semaphore.withPermit(lock));
    });

  /** What the owner's rules and earlier yeses say about a page, or null for auto mode. */
  const ruledPage = (input: string, site: string) =>
    Effect.gen(function* () {
      const controls = yield* deps.controls;

      if (decide(controls, PAGE_KEY) === "deny") return refuse(denyText(PAGE_KEY));

      const rule = ruleFor(controls, PAGE_KEY);

      // With Ask, `gate` had a yes to this call before the page was looked for.
      if (rule === "ask" || (rule === "allow" && !(yield* deps.unattended))) return ALLOW;

      const grants = yield* deps.grants;

      if (grants.always.includes(PAGE_KEY) || grants.sites?.includes(site) === true) return ALLOW;

      const single = yield* grantFor(PAGE_KEY, input);

      if (!grants.once.includes(single)) return null;

      yield* deps.saveGrants({ ...grants, once: grants.once.filter((item) => item !== single) });

      return ALLOW;
    });

  /**
   * Whether the agent may read a page whose address nobody named (Pages.ts). `attended`: a
   * person can answer. Else a stop is final, as in a run that an automation started.
   */
  const openPage = (url: string, attended: boolean) =>
    Effect.gen(function* () {
      const input = JSON.stringify({ url });
      const site = hostOf(url);
      const ruled = ruledPage(input, site);
      const now = yield* ruled.pipe(Effect.orDie, Semaphore.withPermit(lock));

      if (now !== null) return now;

      return yield* judged(PAGE_KEY, input, ruled, (reason) =>
        attended
          ? stop(PAGE_KEY, input, reason, undefined, {
              card: ApprovalCards.pageCard(url, site),
              site,
            })
          : Effect.succeed(refuse(`Auto mode stopped this page. ${reason} ${NOBODY_THERE}`)),
      );
    });

  /** The answer of the owner's rules and earlier yeses, or null when they leave it to auto mode. */
  const ruledNow = (tool: string, input: string, program?: string) =>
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

      const ruled = FolderMcp.keyOf(tool);
      const verdict = decide(controls, ruled);

      if (verdict === "deny") return refuse(denyText(tool));

      const rule = ruleFor(controls, ruled);

      if (rule === "allow") return (yield* deps.unattended) ? null : ALLOW;

      if (grants.always.includes(tool)) return ALLOW;

      if (grants.alike?.some((item) => item.tool === tool && item.input === input) === true)
        return ALLOW;

      const single = yield* grantFor(tool, input);

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({
          ...grants,
          once: grants.once.filter((item) => item !== single),
        });

        return ALLOW;
      }

      if (rule === null) return null;

      if (program !== undefined) {
        if (waiting.has(program)) return refuse(ONE_QUESTION);

        waiting.add(program);
      }

      return yield* ask(tool, input, single);
    });

  const byRule = (tool: string, input: string, program?: string) =>
    ruledNow(tool, input, program).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /**
   * Ask the owner about a tool in ALWAYS_ASKED, for every provider. One
   * yes is good for one call with exactly this input. With `mayAsk` false only a yes that
   * is there counts: the owner had the question already. `about` is a card that says more than
   * the input does; the yes still holds for the input only. `merges` are the changes that a yes
   * merges, in this order.
   */
  const approve = (
    tool: string,
    input: string,
    mayAsk = true,
    about?: AskCard,
    merges?: ReadonlyArray<MergeAsked>,
  ) =>
    Effect.gen(function* () {
      const off = refusal(yield* deps.controls, tool);

      if (off !== null) return refuse(off);

      if (input.length > INPUT_LIMIT) return refuse("This is too long for the owner to review.");

      const grants = yield* deps.grants;
      const single = yield* grantFor(tool, input);

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({ ...grants, once: grants.once.filter((item) => item !== single) });

        return ALLOW;
      }

      const open = yield* waits;

      if (open.some((item) => item.tool === tool && item.input === input))
        return refuse(
          "The owner has this question already. End your turn; the answer arrives as your next message.",
        );

      if (!mayAsk) return refuse("The owner did not approve it. Ask them in words what to do.");

      if (open.length >= OPEN_LIMIT)
        return refuse(
          "The owner has several open questions from this chat. End your turn and wait.",
        );

      return yield* ask(tool, input, single, null, null, about, merges);
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /** File the question about a call of a page: one at a time for each App. */
  const askForApp = (app: string, name: string, input: string, reason: string | null) =>
    Effect.gen(function* () {
      if ((appDenials.get(app) ?? 0) >= APP_DENIAL_LIMIT)
        return refuse(`The owner did not allow ${name}.`);

      const asked = yield* deps.kv.list(PendingApproval, "appr:");

      if (!asked.some(([, item]) => item.app === app))
        yield* ask(name, input, yield* appGrant(app, name, input), app, reason);

      return refuse(
        `${name} needs the owner's approval. The question is in the chat: try again after they allow it.`,
      );
    });

  /** What the owner's rules and yeses say about a call of a page, or null for auto mode. */
  const ruledNowForApp = (app: string, server: string, tool: string, input: string) =>
    Effect.gen(function* () {
      const controls = yield* deps.controls;
      const name = mcpToolKey(server, tool);
      const verdict = decide(controls, name);

      if (!serverOn(controls, server) || verdict === "deny" || ALWAYS_ASKED.includes(name))
        return refuse(`${tool} is turned off in this chat.`);

      const grants = yield* deps.grants;

      if (ruleFor(controls, name) === "allow" || grants.always.includes(name)) return ALLOW;

      const single = yield* appGrant(app, name, input);

      if (grants.once.includes(single)) {
        yield* deps.saveGrants({ ...grants, once: grants.once.filter((item) => item !== single) });

        return ALLOW;
      }

      return verdict === "ask" ? yield* askForApp(app, name, input, null) : null;
    });

  /**
   * Whether the page of an MCP App may call a tool of its server now, by the same controls and
   * the same check as the agent. A question refuses this call; the page calls again after a
   * yes. One question of a page at a time, and its single approvals are not the agent's.
   */
  const gateApp = (app: string, server: string, tool: string, input: string) =>
    Effect.gen(function* () {
      const ruled = yield* ruledNowForApp(app, server, tool, input).pipe(
        Effect.orDie,
        Semaphore.withPermit(lock),
      );

      if (ruled !== null) return ruled;

      const name = mcpToolKey(server, tool);

      if (isSafe(name, input)) return ALLOW;

      const { alike = [], denied = [] } = yield* deps.grants;
      const single = yield* appGrant(app, name, input).pipe(Effect.orDie);

      const isAnswered = yield* answers(
        name,
        input,
        single,
        deps.kv.list(PendingApproval, "appr:").pipe(
          Effect.map((rows) => rows.flatMap(([, item]) => (item.grant === single ? [item] : []))),
          Effect.orDie,
        ),
      );

      const opinion = yield* deps.judge(name, input, { allowed: alike, denied }, server);

      return yield* Effect.gen(function* () {
        if (yield* isAnswered)
          return refuse(`The owner answered the question about ${tool} just now. Try it again.`);

        // The owner can have changed the rules too.
        const now = yield* ruledNowForApp(app, server, tool, input);

        if (now !== null) return now;

        if (opinion.kind === "run") return ALLOW;

        if (opinion.kind === "long")
          return refuse(`This ${tool} call is too long for Farstep to check.`);

        return yield* askForApp(app, name, input, opinion.reason);
      }).pipe(Effect.orDie, Semaphore.withPermit(lock));
    });

  /**
   * A person answers a card, and Farstep does what a yes allows before `answer` closes it: a
   * second answer meanwhile changes nothing. The same answer can come again, for a try that was
   * cut off. "gone": something else closed the card. "taken": it has another answer.
   */
  const take = (approvalId: string, decision: Decision) =>
    Effect.gen(function* () {
      const pending = Option.getOrNull(yield* deps.kv.get(PendingApproval, key(approvalId)));

      if (pending === null) return "gone" as const;

      const now = Date.now();
      const { taken } = pending;

      if (taken !== undefined && taken.decision !== decision && now - taken.at < TAKEN_MS)
        return "taken" as const;

      yield* deps.kv.put(PendingApproval, key(approvalId), {
        ...pending,
        taken: { decision, at: now },
      });

      return {
        /** The changes that a yes merges, in order; none for a card about something else. */
        merges: decision === "deny" ? [] : mergesOf(pending),
        /** For a no: the changes of a card for several. One can have had its own yes before. */
        refused: decision === "deny" && pending.rest !== undefined ? mergesOf(pending) : [],
        /** The project that an "always" lets this one message. */
        peer:
          decision === "always" && pending.tool === MESSAGE_PROJECT
            ? (pending.card?.project?.id ?? null)
            : null,
        /** The time in which changes merge without a question, which a yes gives. */
        grant:
          decision !== "deny" && pending.tool === MERGE_GRANT
            ? Option.getOrNull(Schema.decodeUnknownOption(GrantInput)(pending.input))
            : null,
      };
    }).pipe(Effect.orDie);

  /** `lost`: why a yes does not count, such as a new commit since the card about a merge. */
  const answer = (approvalId: string, given: Decision, reason = "", lost: string | null = null) =>
    Effect.gen(function* () {
      const stored = yield* deps.kv.get(PendingApproval, key(approvalId));

      if (Option.isNone(stored)) return;

      const pending = stored.value;

      const decision =
        given === "always" && ALWAYS_ASKED.includes(pending.tool) ? ("once" as const) : given;

      const done = Entry.cases.ApprovalDone.make({
        id: "",
        at: 0,
        approvalId,
        decision,
        // Such a yes can hold for more than this call, and Api.ts saved that part.
        said: saidOf(
          pending.card,
          (pending.card?.always ?? null) === null ? decision : given,
          reason,
        ),
      });

      yield* deps.kv.remove(key(approvalId));

      // A plan that already waited when plan mode was removed.
      if (pending.tool === PLAN_KEY)
        return yield* deps.enqueue(`appr-${approvalId}`, planAnswer(decision, reason), done);

      if (pending.merge !== undefined) {
        const what = standsAlone(pending.card, decision);

        if (decision !== "deny" && lost !== null) {
          // The person sees their yes on the card, so the chat must say that nothing merges by it.
          yield* deps.append(done);

          return yield* deps.enqueue(
            `appr-${approvalId}`,
            `The owner said yes ("${what}"), but that yes does not count: ${lost} Nothing merges by it, and the owner sees that. If the merge is still right, call change_merge again: it asks them anew.`,
            Entry.cases.Notice.make({
              id: "",
              at: 0,
              text: `Your yes did not count: ${lost} Nothing was merged.`,
            }),
          );
        }

        return yield* deps.enqueue(
          `appr-${approvalId}`,
          decision === "deny"
            ? `The owner said no to this merge ("${what}"). Do not ask for it again${reason.trim() === "" ? ". Go on another way, or ask what they want." : `; the owner says: ${reason.trim()}`}`
            : merging(what),
          done,
        );
      }

      // Farstep saved it (`take`, then `grantMerges` in Api.ts): a yes must not wait for the agent.
      if (pending.tool === MERGE_GRANT && decision !== "deny")
        return yield* deps.enqueue(
          `appr-${approvalId}`,
          lost === null
            ? "The owner said yes, and the permission to merge without a question holds now. Do not call merge_grant for it again. Go on with what is left of your task, or end your turn."
            : `The owner said yes to the permission to merge without a question, but it was not saved: ${lost} Tell them so.`,
          done,
        );

      const grants = yield* deps.grants;

      // Such a yes is saved with the project (`take`, then `allowPeer` in Api.ts), and a grant
      // for this call would stay after the owner takes it back.
      const lasting = given === "always" && pending.tool === MESSAGE_PROJECT;

      if (decision === "once" && !lasting)
        yield* deps.saveGrants({
          ...grants,
          once: [...grants.once, pending.grant ?? `${pending.tool}|${pending.input}`],
        });

      // After a no to changed workflow files, each later push of such files in this chat asks.
      const stopped =
        pending.stopped ?? (pending.tool === WORKFLOW_PUSH ? pending.input : undefined);

      if (decision === "deny" && stopped !== undefined)
        yield* deps.saveGrants({ ...grants, denied: noted(grants.denied, pending.tool, stopped) });

      const { site } = pending;

      if (decision === "always" && site !== undefined) {
        yield* deps.saveGrants({ ...grants, sites: [...new Set([...(grants.sites ?? []), site])] });
        yield* closeCards(
          (yield* waits).flatMap((item) =>
            item.site === site
              ? [{ id: item.approvalId, done: true, how: `You allowed ${site}.`, tell: null }]
              : [],
          ),
        );

        return yield* deps.enqueue(
          `appr-${approvalId}`,
          `The owner approved all pages on ${site} in this chat. Read the pages there that waited for a yes now, and go on with the task.`,
          done,
        );
      }

      // Not the whole tool: a yes to one command is no yes to every command.
      if (decision === "always" && stopped !== undefined)
        yield* deps.saveGrants({
          ...grants,
          once: [...grants.once, pending.grant ?? `${pending.tool}|${pending.input}`],
          alike: noted(grants.alike, pending.tool, stopped),
        });

      if (decision === "always" && stopped === undefined && !grants.always.includes(pending.tool))
        yield* deps.saveGrants({ ...grants, always: [...grants.always, pending.tool] });

      const app = pending.app ?? null;

      if (app !== null) {
        if (decision === "deny") appDenials.set(app, (appDenials.get(app) ?? 0) + 1);

        // The page calls again by itself. Only words of the owner's are for the agent.
        if (decision !== "deny" || reason.trim() === "") yield* deps.append(done);
        else
          yield* deps.enqueue(
            `appr-${approvalId}`,
            `The owner denied a ${pending.tool} call that the page of an MCP App wanted to make, not you. The owner says: ${reason.trim()}`,
            done,
          );

        return;
      }

      const text =
        pending.tool === WORKFLOW_PUSH
          ? workflowAnswer(decision, reason)
          : decision === "deny"
            ? `The owner denied the ${pending.tool} call. Do not call it again with that input; ${reason.trim() === "" ? "go on another way, or ask the owner." : `the owner says: ${reason.trim()}`}`
            : `The owner approved the ${pending.tool} call${decision === "always" ? (stopped === undefined ? ", and every later call of it in this chat" : ", and later calls like it in this chat") : ""}. Run it again now with the same input and go on with the task.`;

      yield* deps.enqueue(`appr-${approvalId}`, text, done);
    }).pipe(Effect.orDie);

  /** The owner said yes in words: close their cards about the same thing. */
  const saidYes = (tool: string, same: (input: string) => boolean) =>
    Effect.gen(function* () {
      for (const { approvalId, ...item } of yield* waits) {
        if (item.tool !== tool || !same(item.input)) continue;

        yield* deps.kv.remove(key(approvalId));
        yield* deps.append(
          Entry.cases.ApprovalDone.make({ id: "", at: 0, approvalId, decision: "once" }),
        );
      }
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /** The open questions about calls that the agent can go on without. */
  const leftOver = waits.pipe(
    Effect.map((items) => items.filter(({ tool }) => !ALWAYS_ASKED.includes(tool))),
    Effect.orDie,
  );

  /** Take back questions about calls that the agent does not need any more. Nothing runs by it. */
  const takeBack = (which: (item: typeof PendingApproval.Type) => boolean) =>
    Effect.gen(function* () {
      const over = (yield* leftOver).filter(which);

      for (const { approvalId } of over) {
        yield* deps.kv.remove(key(approvalId));
        yield* deps.append(
          Entry.cases.ApprovalDone.make({
            id: "",
            at: 0,
            approvalId,
            decision: "deny",
            withdrawn: true,
          }),
        );
      }

      return over.length;
    });

  const withdraw = (which: (item: typeof PendingApproval.Type) => boolean) =>
    takeBack(which).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /** Whether a yes on a card waits for this call. The call uses it up, so no words are looked for. */
  const hasYes = (tool: string, input: string) =>
    Effect.gen(function* () {
      return (yield* deps.grants).once.includes(yield* grantFor(tool, input));
    }).pipe(Effect.orDie);

  /**
   * A person said yes to the merge of this change, on a card or with a Merge button: the open
   * cards about it are answered. With `repository` null, all changes of the thread. Without
   * `wake` the agent gets no turn for it. A card for several changes is answered when each of the
   * others is in `settled`: it has a yes too, or merged. Until then it still asks.
   */
  const mergeAllowed = (
    threadId: ThreadId,
    repository: string | null,
    wake: boolean,
    settled: ReadonlyArray<ChangeRef> = [],
  ) => {
    const isThis = (one: ChangeRef) =>
      one.threadId === threadId && (repository === null || one.repository === repository);

    return Effect.gen(function* () {
      for (const item of yield* waits) {
        const { approvalId, card } = item;
        const asked = mergesOf(item);

        if (!asked.some(isThis)) continue;

        if (!asked.every((one) => isThis(one) || settled.some((other) => sameChange(one, other))))
          continue;

        const done = Entry.cases.ApprovalDone.make({
          id: "",
          at: 0,
          approvalId,
          decision: "once",
          said: saidOf(card, "once", ""),
        });

        yield* deps.kv.remove(key(approvalId));
        yield* wake
          ? deps.enqueue(`appr-${approvalId}`, merging(standsAlone(card, "once")), done)
          : deps.append(done);
      }
    }).pipe(Effect.orDie, Semaphore.withPermit(lock));
  };

  /** The questions that the agent waits for. */
  const open = waits.pipe(Effect.orDie);

  const close = (over: ReadonlyArray<Over>) =>
    closeCards(over).pipe(Effect.orDie, Semaphore.withPermit(lock));

  /** The owner's rules or a later yes answer some open questions now: close these. */
  const closeRuled = Effect.gen(function* () {
    const controls = yield* deps.controls;
    const grants = yield* deps.grants;

    const over = (yield* waits).flatMap(({ approvalId: id, tool }): ReadonlyArray<Over> => {
      if (refusal(controls, tool) !== null)
        return [{ id, done: false, how: "The settings turn this off now.", tell: denyText(tool) }];

      const allowed =
        !ALWAYS_ASKED.includes(tool) &&
        (ruleFor(controls, FolderMcp.keyOf(tool)) === "allow" || grants.always.includes(tool));

      return allowed
        ? [
            {
              id,
              done: true,
              how: "This needs no question any more.",
              tell: `The owner allows ${tool} in this chat now. Run the call that waited again with the same input, and go on with the task.`,
            },
          ]
        : [];
    });

    yield* closeCards(over);
  }).pipe(Effect.orDie, Semaphore.withPermit(lock));

  return {
    gate,
    gateApp,
    openPage,
    approve,
    answer,
    saidYes,
    hasYes,
    take,
    merging: mergeAllowed,
    leftOver,
    withdraw,
    open,
    close,
    closeRuled,
  };
};

/** The person reads the card and the agent's last words one after the other. */
const NOT_TWICE =
  "Do not say again what is on the card, or that you are waiting: write only what they must know and the card cannot tell, in one or two lines.";

/** What an agent does after auto mode stopped a call. */
const AFTER_STOP = `Do not retry it now, and do not reach the same result another way. Go on with the work that does not need it. When nothing is left, end your turn: the owner's answer arrives as a message. If the work needs the call, report it as blocked: a report that it is done takes the question back. ${NOT_TWICE}`;

/** An automation started the run, so a question about a page would hold it up. */
const NOBODY_THERE =
  "The owner was not asked, because an automation started this run. Go on without the page and do not guess what it holds. At the end, say which page you could not read, and that the owner can add its full address to the automation's prompt.";

/** The agent reports its work as done while the owner still has questions about its calls. */
export const stillAsks = (questions: ReadonlyArray<string>) =>
  `The report is saved, but the owner still has your question${questions.length === 1 ? "" : "s"} about ${questions.length === 1 ? "a call that was" : "calls that were"} not run: ${questions.map((text) => `"${text}"`).join(", ")}. If you still need a yes to go on, call work_report again with the outcome "blocked". If you do not, report the same once more: that takes ${questions.length === 1 ? "the question" : "the questions"} back.`;

/** Auto mode could not read a call. The agent can make it shorter, and the owner cannot. */
const TOO_LONG =
  "Farstep did not run this call: it is too long to check. The owner was not asked, because you can solve this yourself. Write new files and change existing ones with your edit tool, not with a script that holds the text, and keep shell commands short. If the call cannot be made shorter, go on without it and say so at the end.";

/** The owner's answer came while a model read the same call. */
const ANSWERED =
  "Farstep did not run this call: the owner answered the question about it at the same moment. Do not make it again before you read that answer. It arrives as your next message: go on with other work, or end your turn.";

/** No model answered. Most often they are busy for a minute. */
const NO_ANSWER =
  "Farstep did not run this call: its check of risky calls did not answer. The owner was not asked. Go on with other work, or wait a minute, and then make the same call once more.";

const merging = (what: string) =>
  `The owner said yes ("${what}"). Farstep does it now: it merges by itself when its checks and reviews pass, and its thread shows the result. Do not call change_merge for it again, and do not wait for it. If it is your own change, change nothing more in it. Go on with what is left of your task, or end your turn.`;

const PLAIN_ANSWERS: Readonly<Record<Decision, string>> = {
  once: "Allow it once",
  always: "Allow it in this chat",
  deny: "Don't allow it",
};

/** The answer as the chat shows it: the words on the button, or the person's own. */
const saidOf = (card: AskCard | undefined, decision: Decision, reason: string) =>
  decision === "deny" && reason.trim() !== ""
    ? reason.trim()
    : (card?.[decision]?.label ?? PLAIN_ANSWERS[decision]);

/** The answer with what it is about, for a reader who does not see the card. */
const standsAlone = (card: AskCard | undefined, decision: Decision) =>
  card?.[decision]?.said ?? saidOf(card, decision, "");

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
  decide(controls, FolderMcp.keyOf(tool)) === "deny" ? denyText(tool) : null;

const denyText = (tool: string) =>
  `${tool} is turned off for this chat by the owner's controls. Do not try to get around it; go on without it, or ask the owner.`;
