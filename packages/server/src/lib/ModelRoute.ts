import type { ClaudeChats, ModelChoice, Provider } from "@farstep/contract/Credential";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";

/** What a thread does: `chat` answers the owner directly, `code` works in a workspace. */
export type Use = "chat" | "code";

/** Farstep's own agent runs only the models it knows; Claude Code runs any the plan has. */
export const runsOnKey = (model: string) =>
  anthropicProvider()
    .getModels()
    .some((item) => item.id === model);

/**
 * With both an Anthropic API key and a Claude subscription, each does what it is best at:
 * the key answers chats directly (no workspace to start), and the subscription runs
 * Claude Code for the threads that work on code. The owner can give chats to the
 * subscription too, which costs no API credits.
 */
const claudeFor = (use: Use, chats: ClaudeChats, model: string): Provider =>
  use === "chat" && chats === "key" && runsOnKey(model) ? "anthropic-key" : "claude-subscription";

/**
 * The credential and model a thread runs on, from the owner's choice. Only a choice of
 * one of the two Anthropic credentials is ever moved, and only to the other one while
 * both work: a credential that needs a new sign-in never moves work to a paid key.
 */
export const route = <
  C extends { readonly id: ModelChoice["credentialId"]; readonly provider: Provider },
>(
  chosen: ModelChoice | null,
  working: ReadonlyArray<C>,
  use: Use,
  chats: ClaudeChats = "key",
): ModelChoice | null => {
  if (chosen === null) return null;

  const own = working.find((item) => item.id === chosen.credentialId);

  if (own?.provider !== "claude-subscription" && own?.provider !== "anthropic-key") return chosen;

  const wanted = claudeFor(use, chats, chosen.model);

  if (own.provider === wanted) return chosen;

  const other = working.find((item) => item.provider === wanted);

  return other === undefined ? chosen : { credentialId: other.id, model: chosen.model };
};

/**
 * Whether each chosen model runs on a credential of the space, or on one that the thing had
 * already (`kept`): a client sends a whole reviewer back, also when its credential is gone.
 * What runs checks the credential again, so a kept one gives no access.
 */
export const allOwned = (
  chosen: ReadonlyArray<ModelChoice | null | undefined>,
  owned: ReadonlyArray<string>,
  kept: ReadonlyArray<ModelChoice | null | undefined>,
) =>
  chosen.every(
    (model) =>
      model === null ||
      model === undefined ||
      owned.includes(model.credentialId) ||
      kept.some((item) => item?.credentialId === model.credentialId),
  );
