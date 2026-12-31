import type { AskCard, AskChoice } from "@farstep/contract/Ask";
import {
  ALWAYS_ASKED_LABELS,
  PLAN_KEY,
  TOOL_KEYS,
  type BuiltinTool,
} from "@farstep/contract/Controls";
import { GRANT_TOOL } from "@farstep/contract/Merge";
import type { ThreadAsk } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AGENT_SAYS } from "./ApprovalCards.ts";

/**
 * The question that a thread waits with, short enough for its summary. The inbox answers it there
 * and then, so `whole` is a promise: the person read all that they say yes to.
 */

const TEXT_LIMIT = 600;

const DETAIL_LIMIT = 300;

const OPTIONS_LIMIT = 4;

const OPTION_LIMIT = 60;

/** What a call does, as the row says it. The others go by the names in the settings. */
const CALLS = new Map<string, string>([
  ["bash", "Wants to run a command"],
  ["edit", "Wants to change a file"],
  ["read", "Wants to read a file"],
  ["web_search", "Wants to search the web"],
  ["web_fetch", "Wants to read a web page"],
  [PLAN_KEY, "Has a plan for you to approve"],
]);

const isBuiltin = (tool: string): tool is BuiltinTool => tool in TOOL_KEYS;

const callText = (tool: string) => {
  const said = CALLS.get(tool);

  if (said !== undefined) return said;

  const label = ALWAYS_ASKED_LABELS.get(tool) ?? (isBuiltin(tool) ? TOOL_KEYS[tool] : null);

  if (label !== null) return `Asks: ${label}`;

  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];

  return server === undefined || name === undefined
    ? `Wants to use ${tool}`
    : `Wants to use ${name} of ${server}`;
};

const Command = Schema.fromJsonString(Schema.Struct({ command: Schema.String }));

/** Questions whose card says more than the input does. */
const IN_THREAD: ReadonlyArray<string> = [PLAN_KEY, `mcp__project__${GRANT_TOOL}`];

/** What the thread has that is not here. */
const OPENS = new Map<string, string>([
  ["bash", "Read the command"],
  ["code_mode", "Read the program"],
  ["web_fetch", "See the whole address"],
  [PLAN_KEY, "Read the plan"],
  [`mcp__project__${GRANT_TOOL}`, "See what it allows"],
]);

const opensOf = (tool: string, card: AskCard | undefined) =>
  OPENS.get(tool) ??
  (card !== undefined && card.code !== null ? "Read the script" : "See all of it");

/**
 * A card, short enough for a list. The start of a long script tells nobody what it does, so it
 * stays out when the agent says that in words. Never the raw input: the thread has it.
 */
const listed = (card: AskCard): AskCard => {
  const { code, facts } = card;
  const long = code !== null && code.length > DETAIL_LIMIT;
  const said = facts.some(({ label }) => label === AGENT_SAYS);

  return {
    ...card,
    code: long ? (said ? null : code.slice(0, DETAIL_LIMIT)) : code,
    facts: facts.map((fact) =>
      fact.text.length > DETAIL_LIMIT
        ? { ...fact, text: `${fact.text.slice(0, DETAIL_LIMIT)}…` }
        : fact,
    ),
  };
};

export const ofApproval = (pending: {
  readonly approvalId: string;
  readonly tool: string;
  readonly input: string;
  readonly reason?: string;
  readonly card?: AskCard;
}): ThreadAsk => {
  const { approvalId, card, tool, input, reason = null } = pending;
  const command = tool === "bash" ? Schema.decodeUnknownOption(Command)(input) : Option.none();

  const detail = Option.match(command, {
    onNone: () => input,
    onSome: (value) => value.command,
  });

  const elsewhere = IN_THREAD.includes(tool);
  const shown = card === undefined ? undefined : listed(card);
  const start = shown === undefined ? detail.slice(0, DETAIL_LIMIT) : shown.code;

  const ask: ThreadAsk = {
    kind: "approval",
    id: approvalId,
    text: card?.question ?? callText(tool),
    options: [],
    detail: elsewhere ? null : start,
    reason: reason === null ? null : reason.slice(0, TEXT_LIMIT),
    whole:
      !elsewhere &&
      card?.covered !== false &&
      detail.length <= DETAIL_LIMIT &&
      (reason ?? "").length <= TEXT_LIMIT,
    opens: opensOf(tool, card),
  };

  return shown === undefined ? ask : { ...ask, card: shown };
};

export const ofQuestion = (question: {
  readonly inputId: string;
  readonly question: string;
  readonly options?: ReadonlyArray<string>;
  readonly choices?: ReadonlyArray<AskChoice>;
  /** The key that it asks for. Only the thread has the prompt for it. */
  readonly secret?: unknown;
}): ThreadAsk => {
  const { choices, options = [] } = question;

  const fits =
    options.length > 0 &&
    options.length <= OPTIONS_LIMIT &&
    options.every((option) => option.length <= OPTION_LIMIT);

  const ask: ThreadAsk = {
    kind: "question",
    id: question.inputId,
    text: question.question.slice(0, TEXT_LIMIT),
    options: fits ? options : [],
    detail: null,
    reason: null,
    whole: fits && question.question.length <= TEXT_LIMIT,
    opens: options.length > 0 && !fits ? "See the answers" : "Write an answer",
  };

  if (question.secret !== undefined)
    return { ...ask, options: [], whole: false, opens: "Paste the key" };

  return fits && choices !== undefined ? { ...ask, choices } : ask;
};

/** The form of an MCP server, which only the thread can show. */
export const ofInput = (input: { readonly id: string; readonly server: string }): ThreadAsk => ({
  kind: "input",
  id: input.id,
  text: `${input.server} needs some details from you before the agent can go on.`,
  options: [],
  detail: null,
  reason: null,
  whole: false,
  opens: "Give the details",
});
