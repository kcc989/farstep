import { type Effort, EFFORT_LABELS } from "@farstep/contract/Controls";
import { modelKey, type ModelChoice, type Offer } from "@farstep/contract/Credential";
import { newerFirst } from "./DefaultModels.ts";
import { effortsOf } from "./ModelEfforts.ts";

/**
 * The model and effort that the project chat gives a new thread. A person says "Opus" or
 * "Sonnet 5.6", not an id, so a name fits each model that has all of its words, in that order.
 */

/** What the project chat asks for. A missing part follows the project. */
export interface Wanted {
  readonly model?: string | undefined;
  readonly part?: number | undefined;
  readonly brief?:
    | { readonly goal: string; readonly constraints: string; readonly done: string }
    | undefined;
  readonly effort?: Effort | undefined;
  /** The worker that starts it goes on from its result. */
  readonly wait?: boolean | undefined;
  /** So many threads do the same task, and the owner keeps one. */
  readonly attempts?: number | undefined;
}

/** What the thread gets. Null follows the project. */
export interface Setup {
  readonly model: ModelChoice | null;
  readonly effort: Effort | null;
  /** The name of the model that the chat asked for. */
  readonly named?: string | undefined;
}

export type Chosen =
  | { readonly ok: true; readonly setup: Setup }
  | { readonly ok: false; readonly reason: string };

/** The models a name can mean. */
export interface Models {
  /** The owner's list, in their order. */
  readonly listed: ReadonlyArray<Offer>;
  /** Every model that the owner's accounts run, in the list or not. */
  readonly all: ReadonlyArray<Offer>;
}

const isVersion = (word: string) => /^\d+(-\d+)*$/.test(word);

/** The words of a name. A version is one word: "GPT6.3 Astra" is "gpt", "6-3", "astra". */
const wordsOf = (name: string): ReadonlyArray<string> =>
  modelKey(name.trim())
    .replaceAll(/([a-z])(?=\d)/g, "$1 ")
    // Numbers side by side stay together, except in "26b".
    .match(/\d+(?:[^a-z0-9]+\d+)*(?![a-z0-9])|[a-z0-9]+/g)
    ?.map((word) => word.replaceAll(/[^a-z0-9]+/g, "-")) ?? [];

/** Whether a model has all the words, in order. "5" is version 5 or 5.6, never 4.5. */
const fits = (words: ReadonlyArray<string>, model: ReadonlyArray<string>) => {
  let found = 0;

  for (const word of model) {
    const wanted = words[found];

    if (wanted === undefined) break;

    if (word === wanted || (isVersion(wanted) && word.startsWith(`${wanted}-`))) found += 1;
  }

  return found === words.length;
};

/** Words that people leave out: "Opus 5" is all of "claude-opus-5". */
const FAMILIES = new Set(["claude", "gemini", "gpt"]);

const withoutFamily = (words: ReadonlyArray<string>) =>
  words.filter((word) => !FAMILIES.has(word)).join(" ");

/** What kind of model it is, without its version. */
const kindOf = (offer: Offer) =>
  wordsOf(offer.key).filter((word) => !isVersion(word) && word !== "preview");

const versionOf = (offer: Offer) => wordsOf(offer.key).find(isVersion) ?? "";

/**
 * The offers a name can mean: one when it is clear, none when nothing fits, and several when
 * the owner must say which. A model named in full comes first, then the owner's list, where
 * their order decides. Outside the list the newest version is taken, and only when all that fits
 * is one kind of model or a variant of it: "Neon" is not "Neon fast", and "mini" is not clear.
 */
export const offersNamed = ({ listed, all }: Models, name: string): ReadonlyArray<Offer> => {
  const words = wordsOf(name);

  if (words.length === 0) return [];

  const both = [...listed, ...all];

  const fitting = (offers: ReadonlyArray<Offer>) =>
    offers.filter((offer) => fits(words, wordsOf(offer.key)));

  const clear =
    both.find((offer) => offer.key === modelKey(name.trim())) ??
    fitting(both).find((offer) => withoutFamily(wordsOf(offer.key)) === withoutFamily(words)) ??
    fitting(listed)[0];

  if (clear !== undefined) return [clear];

  const others = fitting(all).toSorted((a, b) => newerFirst(versionOf(a), versionOf(b)));

  const plain = others.find((offer) =>
    others.every((other) => {
      const kind = kindOf(other);

      return kindOf(offer).every((word) => kind.includes(word));
    }),
  );

  return plain === undefined ? others : [plain];
};

const keysOf = (offers: ReadonlyArray<Offer>) => [...new Set(offers.map((offer) => offer.key))];

/** The most models that a refusal names. */
const NAMED_LIMIT = 12;

/** The model names, for the project chat: a new model can be one that it does not know. */
export const modelGuide = ({ listed, all }: Models) => {
  if (all.length === 0) return "";

  const shown = keysOf(listed);

  // OpenRouter has hundreds.
  const others = keysOf(all.filter((offer) => offer.provider !== "openrouter-key")).filter(
    (key) => !shown.includes(key),
  );

  return [
    "# Models",
    "The models that a new thread can run on. You may not know the newest ones.",
    `- The owner's list: ${shown.join(", ") || "(empty)"}`,
    ...(others.length === 0 ? [] : [`- Also: ${others.join(", ")}`]),
    ...(all.some((offer) => offer.provider === "openrouter-key")
      ? ["- Also every model of OpenRouter, by its name there."]
      : []),
  ].join("\n");
};

/** Turn what the chat asks for into a model and an effort, or say why that cannot be. */
export const choose = (
  wanted: Wanted,
  models: Models,
  /** The model that the thread runs when the chat names none. */
  usual: Offer | undefined,
): Chosen => {
  const found = wanted.model === undefined ? [] : offersNamed(models, wanted.model);
  const named = found.length === 1 ? found[0] : undefined;

  if (found.length > 1)
    return {
      ok: false,
      reason: `"${wanted.model}" can mean several models: ${keysOf(found).slice(0, NAMED_LIMIT).join(", ")}. Ask the owner which one, unless their words say it`,
    };

  if (wanted.model !== undefined && named === undefined) {
    const keys = keysOf(models.listed);

    return {
      ok: false,
      reason:
        models.all.length === 0
          ? "no model can be chosen here: no model account works"
          : `no model of the owner's accounts fits "${wanted.model}". Their list has: ${keys.join(", ")}. Start it on another model only when the owner says so`,
    };
  }

  const runs = named ?? usual;
  const efforts = runs === undefined ? null : effortsOf(runs.provider, runs.choice.model);

  if (wanted.effort !== undefined && efforts !== null && !efforts.includes(wanted.effort))
    return {
      ok: false,
      reason:
        efforts.length === 0
          ? `the effort of ${runs?.key} cannot be set`
          : `${runs?.key} has no effort "${EFFORT_LABELS[wanted.effort]}". Choose one of: ${efforts.join(", ")}`,
    };

  return {
    ok: true,
    setup: {
      model: named?.choice ?? null,
      effort: wanted.effort ?? null,
      named: named?.key,
    },
  };
};
