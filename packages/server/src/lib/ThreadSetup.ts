import { type Effort, EFFORT_LABELS } from "@farstep/contract/Controls";
import { modelKey, type ModelChoice, type Offer } from "@farstep/contract/Credential";
import { effortsOf } from "./ModelEfforts.ts";

/**
 * The model and effort that the project chat gives a new thread. A person says "Opus" or
 * "Sonnet 5.6", not an id, so a name fits each model that has all of its words, in that order.
 */

/** What the project chat asks for. A missing part follows the project. */
export interface Wanted {
  readonly model?: string | undefined;
  readonly effort?: Effort | undefined;
  /** The worker that starts it goes on from its result. */
  readonly wait?: boolean | undefined;
}

/** What the thread gets. Null follows the project. */
export interface Setup {
  readonly model: ModelChoice | null;
  readonly effort: Effort | null;
}

export type Chosen =
  | { readonly ok: true; readonly setup: Setup }
  | { readonly ok: false; readonly reason: string };

const wordsOf = (name: string) =>
  modelKey(name)
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");

/** The offer a name means: the exact model, else the first of the owner's list that fits. */
export const offerNamed = (offers: ReadonlyArray<Offer>, name: string): Offer | undefined => {
  const words = wordsOf(name);

  if (words.length === 0) return undefined;

  return (
    offers.find((offer) => offer.key === modelKey(name.trim())) ??
    offers.find((offer) => {
      // In order, so "Opus 5.5" is not Opus 5.6, which has a 5 too.
      let found = 0;

      for (const word of wordsOf(offer.key)) if (word === words[found]) found += 1;

      return found === words.length;
    })
  );
};

/** Turn what the chat asks for into a model and an effort, or say why that cannot be. */
export const choose = (
  wanted: Wanted,
  offers: ReadonlyArray<Offer>,
  /** The model that the thread runs when the chat names none. */
  usual: Offer | undefined,
): Chosen => {
  const named = wanted.model === undefined ? undefined : offerNamed(offers, wanted.model);

  if (wanted.model !== undefined && named === undefined) {
    const keys = [...new Set(offers.map((offer) => offer.key))];

    return {
      ok: false,
      reason:
        keys.length === 0
          ? "no model can be chosen here: no model account works"
          : `no model fits "${wanted.model}". Choose one of: ${keys.join(", ")}`,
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
    setup: { model: named?.choice ?? null, effort: wanted.effort ?? null },
  };
};
