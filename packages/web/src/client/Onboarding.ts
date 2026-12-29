import type { Credential } from "@farstep/contract/Credential";
import type { CloudflareStatus } from "@farstep/contract/Cloudflare";
import type { GitHubStatus } from "@farstep/contract/GitHub";
import type { LinearStatus } from "@farstep/contract/Linear";
import type { Preferences } from "@farstep/contract/Preferences";
import type { Project } from "@farstep/contract/Project";
import type { Member } from "@farstep/contract/User";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

/** The steps of the welcome flow, in order. */
export const SetupStep = Schema.Literals(["model", "account", "chat", "tools", "deploys", "you"]);

export type SetupStep = typeof SetupStep.Type;

/** The way to a first answer. */
export const FIRST_STEPS: ReadonlyArray<SetupStep> = ["model", "account", "chat"];

export type LaterStep = Exclude<SetupStep, "model" | "account" | "chat">;

/**
 * What makes Farstep better and can wait. GitHub, Linear and Cloudflare are set up once
 * for the whole deployment, so only an admin gets those. Unknown role (still loading): all.
 */
export const laterStepsFor = (role: Member["role"] | null): ReadonlyArray<LaterStep> =>
  role === "member" ? ["you"] : ["tools", "deploys", "you"];

/** How many of these steps are done. */
export const doneCount = (steps: ReadonlyArray<SetupStep>, done: ReadonlySet<SetupStep>) =>
  steps.filter((step) => done.has(step)).length;

/** What the setup steps look at. Each part is null until it loads. */
export interface SetupFacts {
  readonly credentials: ReadonlyArray<Credential> | null;
  readonly github: GitHubStatus | null;
  readonly linear: LinearStatus | null;
  readonly cloudflare: CloudflareStatus | null;
  readonly preferences: Preferences | null;
  readonly projects: ReadonlyArray<Project> | null;
  readonly member: Member | null;
}

/**
 * Which steps are done, read from the deployment itself, not from a flag: so a
 * second device, or a second person on the same deployment, sees the same state.
 */
export const doneSteps = (facts: SetupFacts): ReadonlySet<SetupStep> => {
  const done = new Set<SetupStep>();

  if (facts.credentials?.some((credential) => credential.status !== "failed") === true)
    done.add("model");

  // A way back in that does not depend on this browser's storage.
  if (facts.member !== null && facts.member.passkeys + facts.member.providers.length > 0)
    done.add("account");

  const github = facts.github !== null && facts.github.app !== null;
  const linear = facts.linear?.workspace != null;

  if (github || linear) done.add("tools");

  if (facts.cloudflare?.account != null) done.add("deploys");

  if ((facts.preferences?.instructions.trim() ?? "") !== "") done.add("you");

  if ((facts.projects?.length ?? 0) > 0) done.add("chat");

  return done;
};

/** A deployment with nothing set up yet: no model and no chat. */
export const isFresh = (facts: SetupFacts) =>
  facts.credentials !== null &&
  facts.projects !== null &&
  facts.credentials.length === 0 &&
  facts.projects.length === 0;

/*
 * This device's place in the welcome flow:
 * - null: never opened it. Home opens it once on a fresh deployment.
 * - "seen": opened it. Home shows a small "Finish setting up" card instead.
 * - "done": closed the card. Nothing more is shown.
 */

export const OnboardingMark = Schema.Literals(["seen", "done"]);

export type OnboardingMark = typeof OnboardingMark.Type;

const KEY = "farstep.onboarding";

export const readOnboarding = (): OnboardingMark | null => {
  try {
    const value = globalThis.localStorage.getItem(KEY);

    return value === "seen" || value === "done" ? value : null;
  } catch {
    return null;
  }
};

/** Keep the mark on this device. "seen" never replaces "done". */
export const MarkOnboarding = Command.make(
  "farstep/MarkOnboarding",
  { args: { mark: OnboardingMark } },
  ({ mark }) =>
    Effect.sync(() => {
      try {
        if (mark === "seen" && readOnboarding() === "done") return;

        globalThis.localStorage.setItem(KEY, mark);
      } catch {
        // Private mode: the mark lasts for this page only.
      }
    }),
);

const STEP_KEY = "farstep.onboarding.step";
const DRAFT_KEY = "farstep.onboarding.draft";

const inTab = <A>(use: (storage: Storage) => A, otherwise: A): A => {
  try {
    return use(globalThis.sessionStorage);
  } catch {
    return otherwise;
  }
};

const isStep = Schema.is(SetupStep);

/** The step this tab was on: a reload, or the way back from a provider, goes on from there. */
export const readStep = (): SetupStep => {
  const value = inTab((storage) => storage.getItem(STEP_KEY), null);

  return isStep(value) ? value : "model";
};

export const keepStep = (step: SetupStep) =>
  inTab((storage) => storage.setItem(STEP_KEY, step), undefined);

/** A message written on Home before there was a model to answer it. The chat step has it. */
export const keepFirstMessage = (text: string) =>
  inTab((storage) => storage.setItem(DRAFT_KEY, text), undefined);

export const readFirstMessage = () => inTab((storage) => storage.getItem(DRAFT_KEY), null) ?? "";

/** First messages to offer on the chat step. GitHub ones only when GitHub is connected. */
export const starterPrompts = (github: boolean): ReadonlyArray<string> => [
  "Give me a short tour of what you can do here, then ask what I'm working on.",
  "Search the web for this week's most important AI news and summarize it in five bullets.",
  ...(github
    ? [
        "List the GitHub repositories you can reach and suggest one small, useful improvement for the most active one.",
      ]
    : ["Make me an artifact to track my habits this week, with boxes I can check."]),
];
