import { type ModelEntry, Provider } from "@farstep/contract/Credential";
import { catalog } from "./ProviderModels.ts";

/**
 * The default model list, chosen from what each provider offers now. A new version of a model
 * takes the place of the old one here, with no change to the code and none in the clients:
 * they get the result with the model settings.
 *
 * What is written down is which kinds of model come first, never a version. The first model of
 * the first provider that is connected is the one new chats and projects start on.
 */

interface Line {
  /** Matches a model id: the version, then the tier ("astra") when the line has several. */
  readonly ids: RegExp;
  /** How many to take, newest first. */
  readonly keep: number;
}

const claude = (tier: string, keep: number): Line => ({
  ids: new RegExp(`^claude-${tier}-([\\d.-]+)$`),
  keep,
});

const CLAUDE_LINES = [claude("opus", 2), claude("sonnet", 1), claude("haiku", 1)];

const LINES: Record<Provider, ReadonlyArray<Line>> = {
  "claude-subscription": CLAUDE_LINES,
  "anthropic-key": CLAUDE_LINES,
  "codex-subscription": [{ ids: /^gpt-([\d.]+)(?:-([a-z]+))?$/, keep: 3 }],
  // The CLI writes ids or names: "gemini-4-argon", "Gemini 4 Argon".
  "antigravity-subscription": [{ ids: /^gemini[- ]([\d.]+)(?:[- ](.+))?$/i, keep: 2 }],
  "openrouter-key": [
    { ids: /^anthropic\/claude-opus-([\d.]+)$/, keep: 1 },
    { ids: /^anthropic\/claude-sonnet-([\d.]+)$/, keep: 1 },
    { ids: /^openai\/gpt-([\d.]+)(?:-([a-z]+))?$/, keep: 2 },
    { ids: /^google\/gemini-([\d.]+)(?:-([a-z]+))?$/, keep: 1 },
  ],
};

/** Below zero when version `a` is newer than `b`: "5-6" and "5.6" are the same version. */
export const newerFirst = (a: string, b: string) => {
  const [left, right] = [a, b].map((version) => version.split(/[.-]/).map(Number));

  for (let part = 0; part < Math.max(left?.length ?? 0, right?.length ?? 0); part += 1) {
    const difference = (right?.[part] ?? 0) - (left?.[part] ?? 0);

    if (difference !== 0) return difference;
  }

  return 0;
};

/** The newest models of a line, one per tier unless the line has only one. */
const newest = ({ ids, keep }: Line, models: ReadonlyArray<string>) => {
  const found = models
    .flatMap((id) => {
      const match = ids.exec(id);

      return match === null ? [] : [{ id, version: match[1] ?? "", tier: match[2] }];
    })
    .toSorted((a, b) => newerFirst(a.version, b.version) || a.id.localeCompare(b.id));

  return found
    .filter(
      ({ tier }, index) =>
        tier === undefined || found.findIndex((item) => item.tier === tier) === index,
    )
    .slice(0, keep)
    .map((item) => item.id);
};

/**
 * The models of a provider that Farstep can run. `offered` is its live list, empty when that is
 * not known. Except for Antigravity, whose CLI runs all that it lists, a model must also be in the bundled
 * catalog: this version of Farstep cannot run a model that is not.
 */
const runnable = (provider: Provider, offered: ReadonlyArray<string>) => {
  const bundled = catalog(provider).map((model) => model.id);
  // Anthropic lists some models only by a dated id, and runs them by the short one too.
  const live = [...new Set(offered.map((id) => id.replace(/-\d{8}$/, "")))];

  const runs =
    provider === "antigravity-subscription" ? live : live.filter((id) => bundled.includes(id));

  return { runs, bundled };
};

/** The provider's default models. `offered` is its live list, empty when that is not known. */
export const defaultModels = (
  provider: Provider,
  offered: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const { runs, bundled } = runnable(provider, offered);

  const pick = (models: ReadonlyArray<string>) =>
    LINES[provider].flatMap((line) => newest(line, models));

  const chosen = pick(runs);

  return chosen.length > 0 ? chosen : pick(bundled);
};

/** The default list of every provider, from the live lists that are known. */
export const defaultsOf = (
  lists: ReadonlyArray<{ readonly provider: Provider; readonly models: ReadonlyArray<string> }>,
): ReadonlyArray<ModelEntry> =>
  Provider.literals.flatMap((provider) =>
    defaultModels(provider, lists.find((list) => list.provider === provider)?.models ?? []).map(
      (model): ModelEntry => ({ provider, model }),
    ),
  );

/** Every model that Farstep can run, for a model that a person names and that no list shows. */
export const everyModel = (
  lists: ReadonlyArray<{ readonly provider: Provider; readonly models: ReadonlyArray<string> }>,
): ReadonlyArray<ModelEntry> =>
  Provider.literals.flatMap((provider) => {
    const { runs, bundled } = runnable(
      provider,
      lists.find((list) => list.provider === provider)?.models ?? [],
    );

    return (runs.length > 0 ? runs : bundled).map((model): ModelEntry => ({ provider, model }));
  });

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether to read a list again. Antigravity's needs a workspace, so it is read only once. */
export const isDue = (provider: Provider, checkedAt: number) =>
  provider !== "antigravity-subscription" && Date.now() - checkedAt > DAY_MS;
