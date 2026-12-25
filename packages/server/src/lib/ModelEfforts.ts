import { COMMON_EFFORTS, Effort } from "@farstep/contract/Controls";
import type { Provider } from "@farstep/contract/Credential";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

/** The bundled catalog that knows each provider's thinking levels. */
const CATALOG = {
  "claude-subscription": anthropicProvider,
  "anthropic-key": anthropicProvider,
  "codex-subscription": openaiCodexProvider,
  "openrouter-key": openrouterProvider,
  // The Antigravity CLI is given no effort (see adapter/Cli.ts).
  "antigravity-subscription": null,
} as const;

/** The context window of a Claude model: Claude Code names it only at the end of a turn. */
export const claudeWindow = (model: string) =>
  anthropicProvider()
    .getModels()
    .find((item) => item.id === model)?.contextWindow ?? null;

/** The effort levels a model takes, lowest first. Empty: its effort cannot be set. */
export const effortsOf = (provider: Provider, model: string): ReadonlyArray<Effort> => {
  const catalog = CATALOG[provider];

  if (catalog === null) return [];

  const known = catalog()
    .getModels()
    .find((item) => item.id === model);

  if (known === undefined) return COMMON_EFFORTS;

  if (!known.reasoning) return [];

  const levels: ReadonlyArray<string> = getSupportedThinkingLevels(known);

  return Effort.literals.filter(
    (effort) =>
      levels.includes(effort) &&
      // Claude Code has no "off".
      !(provider === "claude-subscription" && effort === "off"),
  );
};
