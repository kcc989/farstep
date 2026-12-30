import type * as Schema from "effect/Schema";
import { PROOF_TOOL } from "./Acceptance.ts";
import { toolName } from "./Mcp.ts";
import { PROJECT_SERVER, QUIET_TOOL } from "./ProjectMcp.ts";
import { REPORT_TOOL } from "./Report.ts";
import { SUBMIT_TOOL } from "./ReviewAgents.ts";

const LAST: ReadonlyArray<string> = [REPORT_TOOL, QUIET_TOOL, SUBMIT_TOOL, PROOF_TOOL];

/** Pi's names of the tools that always end the turn. */
export const LAST_TOOLS: ReadonlySet<string> = new Set(
  LAST.map((tool) => toolName(PROJECT_SERVER, tool)),
);

/**
 * Whether a call that worked ends the agent's turn: the model would only be asked once more,
 * with its whole context, to say nothing. The report, a reviewer's result and `stay_quiet` are
 * always the last call. The project chat marks another one with `last`. That ends the turn also when the agent wrote no text: the thread's row
 * shows what it did, and a model that is asked again only says the same in words.
 * Claude Code gets the same rule from a hook (workspace/bin/end-turn).
 */
export const endsTurn = (call: {
  readonly server: string;
  readonly tool: string;
  readonly last: boolean;
}) => call.server === PROJECT_SERVER && (LAST.includes(call.tool) || call.last);

/** A part of a model's message, as Pi has it. */
interface Part {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: Schema.JsonObject;
}

const PREFIX = toolName(PROJECT_SERVER, "");

/** The ids of all calls in a message when one of them ends the turn, or none. */
export const lastCallsIn = (content: ReadonlyArray<Part>): ReadonlyArray<string> => {
  const calls = content.filter((part) => part.type === "toolCall");

  const ends = calls.some(
    ({ arguments: args, name = "" }) =>
      name.startsWith(PREFIX) &&
      endsTurn({
        server: PROJECT_SERVER,
        tool: name.slice(PREFIX.length),
        last: args?.["last"] === true,
      }),
  );

  return ends ? calls.flatMap(({ id }) => (id === undefined ? [] : [id])) : [];
};
