import type { ModelChoice, Provider } from "@farstep/contract/Credential";

/** What a thread does: `chat` answers the owner directly, `code` works in a workspace. */
export type Use = "chat" | "code";

/**
 * With both an Anthropic API key and a Claude subscription, each does what it is best at:
 * the key answers chats directly (no workspace to start), and the subscription runs
 * Claude Code for the threads that work on code. `from` is swapped for `to`.
 */
const SWAP: Record<Use, { readonly from: Provider; readonly to: Provider }> = {
  chat: { from: "claude-subscription", to: "anthropic-key" },
  code: { from: "anthropic-key", to: "claude-subscription" },
};

/**
 * The credential and model a thread runs on, from the project's choice. Only a choice of
 * one of the two Anthropic credentials is ever swapped, and only for the other one.
 */
export const route = <
  C extends { readonly id: ModelChoice["credentialId"]; readonly provider: Provider },
>(
  chosen: ModelChoice | null,
  working: ReadonlyArray<C>,
  use: Use,
): ModelChoice | null => {
  if (chosen === null) return null;

  const swap = SWAP[use];
  const own = working.find((item) => item.id === chosen.credentialId);

  if (own === undefined || own.provider !== swap.from) return chosen;

  const other = working.find((item) => item.provider === swap.to);

  return other === undefined ? chosen : { credentialId: other.id, model: chosen.model };
};
