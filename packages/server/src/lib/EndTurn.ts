import { PROJECT_SERVER } from "./ProjectMcp.ts";
import { REPORT_TOOL } from "./Report.ts";

/**
 * Whether a call that worked ends the agent's turn: the model would only be asked once more,
 * with its whole context, to say nothing. The report is always the last call. The project chat
 * marks one with `last`, and must have written to the owner in the same step (`spoke`).
 * Claude Code gets the same rule from a hook (workspace/bin/end-turn).
 */
export const endsTurn = (call: {
  readonly server: string;
  readonly tool: string;
  readonly last: boolean;
  readonly spoke: boolean;
}) => call.server === PROJECT_SERVER && (call.tool === REPORT_TOOL || (call.last && call.spoke));
