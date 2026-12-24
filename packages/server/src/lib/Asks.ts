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

  const ask: ThreadAsk = {
    kind: "approval",
    id: approvalId,
    text: card?.question ?? callText(tool),
    options: [],
    detail: elsewhere ? null : detail.slice(0, DETAIL_LIMIT),
    reason: reason === null ? null : reason.slice(0, TEXT_LIMIT),
    whole: !elsewhere && detail.length <= DETAIL_LIMIT && (reason ?? "").length <= TEXT_LIMIT,
  };

  return card === undefined
    ? ask
    : { ...ask, card: { ...card, code: card.code?.slice(0, DETAIL_LIMIT) ?? null } };
};

export const ofQuestion = (question: {
  readonly inputId: string;
  readonly question: string;
  readonly options?: ReadonlyArray<string>;
  readonly choices?: ReadonlyArray<AskChoice>;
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
  };

  return fits && choices !== undefined ? { ...ask, choices } : ask;
};

/** The form of an MCP server, which only the thread can show. */
export const ofInput = (input: { readonly id: string; readonly server: string }): ThreadAsk => ({
  kind: "input",
  id: input.id,
  text: `${input.server} needs your input to finish a tool call.`,
  options: [],
  detail: null,
  reason: null,
  whole: false,
});
