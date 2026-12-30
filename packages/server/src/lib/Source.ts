import type { MessageSource } from "@farstep/contract/Run";

/**
 * The id prefixes that Farstep's own messages have. The source of a message is its `source`
 * field; these ids only keep one delivery from running twice. They are read for messages
 * that were stored before that field, and to keep people's ids apart from Farstep's.
 */
const PREFIXES: ReadonlyArray<readonly [string, MessageSource]> = [
  ["sched:", "schedule"],
  ["evt:", "event"],
  ["auto:", "event"],
  ["linear:", "linear"],
  ["github:", "github"],
  ["autofix:", "auto-fix"],
  ["conflict:", "conflict"],
  ["review:", "review"],
  ["page:", "review"],
  ["appr-", "approval"],
  ["route:", "route"],
  ["relay:", "thread"],
  ["agent:", "thread"],
  ["outside:", "outside"],
  ["peer:", "thread"],
  ["github-issue:", "issue"],
  ["issue:", "issue"],
  ["principles:", "person"],
  ["wake:", "reminder"],
  ["ci:", "checks"],
  ["ask:", "answer"],
  ["react:", "reaction"],
  ["mcp:", "tool-result"],
  ["mcptask:", "tool-result"],
  // lib/BackgroundWork.ts
  ["bg:", "tool-result"],
  ["cut:", "tool-result"],
  // lib/Stalled.ts
  ["stalled:", "tool-result"],
  // lib/Report.ts
  ["report:", "tool-result"],
];

const fromId = (requestId: string) =>
  PREFIXES.find(([prefix]) => requestId.startsWith(prefix))?.[1];

/** Where a message came from. */
export const sourceOf = (item: {
  readonly requestId: string;
  readonly source?: MessageSource | undefined;
}): MessageSource => item.source ?? fromId(item.requestId) ?? "person";

/** Whether an id is one that Farstep makes: a person's message may not take it. */
export const isReserved = (requestId: string) => fromId(requestId) !== undefined;
