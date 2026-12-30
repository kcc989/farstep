import {
  type Credential,
  groupModels,
  type ListedModel,
  type ModelChoice,
  modelKey,
  modelList,
  modelName,
  type ModelSettings,
  type Provider,
} from "@farstep/contract/Credential";
import * as Schema from "effect/Schema";
import * as DefaultModels from "./DefaultModels.ts";
import { runsOnKey } from "./ModelRoute.ts";
import { SPARE_MS } from "./UsageLimit.ts";

/**
 * At a usage limit a thread goes on with the next sign-in of the owner's order
 * (`ModelSettings.fallbacks`), and comes back when the limit resets. Only a sign-in that the owner
 * put in the order gets work: one of them can be a key that costs money for each token.
 */

/** A sign-in that is used up, as this thread found it. */
export const Limit = Schema.Struct({
  credentialId: Schema.String,
  /** When the thread may ask it again. */
  until: Schema.Number,
  /** The time that the provider gave. Null: nobody said it, and `until` is a guess. */
  resetsAt: Schema.NullOr(Schema.Number),
});

export type Limit = typeof Limit.Type;

/** With no known reset the thread tries the sign-in again after this time, on its next turn. */
const UNKNOWN_MS = 60 * 60_000;

/** The limits that still hold. */
export const standing = (limits: ReadonlyArray<Limit>, now: number) =>
  limits.filter(({ until }) => until > now);

export const isUsedUp = (limits: ReadonlyArray<Limit>, credentialId: string, now: number) =>
  standing(limits, now).some((limit) => limit.credentialId === credentialId);

export const withLimit = (
  limits: ReadonlyArray<Limit>,
  credentialId: string,
  resetsAt: number | null,
  now: number,
): ReadonlyArray<Limit> => [
  ...standing(limits, now).filter((limit) => limit.credentialId !== credentialId),
  { credentialId, resetsAt, until: (resetsAt ?? now + UNKNOWN_MS) + SPARE_MS },
];

/** When the first of the used-up sign-ins works again, or null when no provider said it. */
export const firstReset = (limits: ReadonlyArray<Limit>, now: number): number | null => {
  const times = limits.flatMap(({ resetsAt }) =>
    resetsAt !== null && resetsAt > now ? [resetsAt] : [],
  );

  return times.length === 0 ? null : Math.min(...times);
};

type SignIn = Pick<Credential, "id" | "provider">;

/**
 * What a sign-in runs in the place of `model`: the same model when it has it, else the first of
 * the owner's list that it runs.
 */
const modelOn = (
  provider: Provider,
  model: string,
  listed: ReadonlyArray<ListedModel>,
  all: ReadonlyArray<ListedModel>,
) => {
  const on = (list: ReadonlyArray<ListedModel>) =>
    list.flatMap(({ key, runs }) => {
      const run = runs.find((entry) => entry.provider === provider);

      // Claude Code runs each model of the plan, and Farstep's own agent only those it knows.
      return run === undefined || (provider === "anthropic-key" && !runsOnKey(run.model))
        ? []
        : [{ key, model: run.model }];
    });

  const own = on(listed);
  const same = [...own, ...on(all)].find(({ key }) => key === modelKey(model));

  return (same ?? own[0])?.model ?? null;
};

/** The first sign-in of the order that can take over. `ready` has only those that work now. */
export const next = (
  model: string,
  ready: ReadonlyArray<SignIn>,
  settings: ModelSettings,
  lists: Parameters<typeof DefaultModels.defaultsOf>[0],
): ModelChoice | null => {
  const listed = modelList({ ...settings, defaults: DefaultModels.defaultsOf(lists) });
  const all = groupModels(DefaultModels.everyModel(lists));

  for (const id of settings.fallbacks ?? []) {
    const signIn = ready.find((item) => item.id === id);
    const found = signIn === undefined ? null : modelOn(signIn.provider, model, listed, all);

    if (found !== null) return { credentialId: id, model: found };
  }

  return null;
};

/** What the chat says when a thread leaves a used-up sign-in. */
export const movedText = (model: string, account: string) =>
  `The usage limit of the plan is reached. This thread goes on with ${modelName(model)} on ${account} until the limit resets.`;

/** And when it comes back to its own. */
export const backText = (model: string, account: string) =>
  `This thread runs on ${modelName(model)} on ${account} again.`;
