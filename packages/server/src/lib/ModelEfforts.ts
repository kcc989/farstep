import { COMMON_EFFORTS, Effort, type Levels } from "@farstep/contract/Controls";
import { type ModelEfforts, modelKey, Provider } from "@farstep/contract/Credential";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { everyModel } from "./DefaultModels.ts";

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

/** Claude models before 5.5, and all of Fable, think at "high" when a request names no level. */
const USUALLY_HIGH = /^claude-(?!(?:opus|sonnet|haiku)-(?:5-[5-9]|[6-9]|\d\d))/;

/** The levels of a model, with the one it runs at when nobody chose (platform.claude.com, 2026-12). */
export const levelsOf = (provider: Provider, model: string): Levels => ({
  efforts: effortsOf(provider, model),
  usual: USUALLY_HIGH.test(modelKey(model)) ? "high" : "medium",
});

/** The levels of every model that can run: a thread can have one that is not in the owner's list. */
export const allLevels = (
  lists: Parameters<typeof everyModel>[0],
  known: (provider: Provider) => ReadonlyArray<string>,
): ReadonlyArray<ModelEfforts> => {
  const every = everyModel(lists);

  return Provider.literals.flatMap((provider) =>
    [
      ...new Set([
        ...known(provider),
        ...every.flatMap((entry) => (entry.provider === provider ? [entry.model] : [])),
      ]),
    ].map((model) => ({ provider, model, ...levelsOf(provider, model) })),
  );
};
