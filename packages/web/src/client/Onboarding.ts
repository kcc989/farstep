import type { Credential } from "@farstep/contract/Credential";
import type { CloudflareStatus } from "@farstep/contract/Cloudflare";
import type { GitHubStatus } from "@farstep/contract/GitHub";
import type { LinearStatus } from "@farstep/contract/Linear";
import type { Preferences } from "@farstep/contract/Preferences";
import type { Project } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

/** The steps of the welcome flow, in order. */
export const SetupStep = Schema.Literals(["model", "tools", "deploys", "you", "chat"]);

export type SetupStep = typeof SetupStep.Type;

export const SETUP_STEPS: ReadonlyArray<SetupStep> = SetupStep.literals;

/**
 * The steps one person sees. GitHub, Linear and Cloudflare are set up once
 * for the whole deployment, so only an admin gets those steps. Unknown role (still loading): all.
 */
export const stepsFor = (role: "admin" | "member" | null): ReadonlyArray<SetupStep> =>
  role === "member"
    ? SETUP_STEPS.filter((step) => step !== "tools" && step !== "deploys")
    : SETUP_STEPS;

/** How many of these steps are done. */
export const doneCount = (steps: ReadonlyArray<SetupStep>, done: ReadonlySet<SetupStep>) =>
  steps.filter((step) => done.has(step)).length;

/** Steps that a deployment needs before agents can work. The others are optional. */
export const REQUIRED_STEPS: ReadonlySet<SetupStep> = new Set(["model"]);

/** What the setup steps look at. Each part is null until it loads. */
export interface SetupFacts {
  readonly credentials: ReadonlyArray<Credential> | null;
  readonly github: GitHubStatus | null;
  readonly linear: LinearStatus | null;
  readonly cloudflare: CloudflareStatus | null;
  readonly preferences: Preferences | null;
  readonly projects: ReadonlyArray<Project> | null;
}

/**
 * Which steps are done, read from the deployment itself, not from a flag: so a
 * second device, or a second person on the same deployment, sees the same state.
 */
export const doneSteps = (facts: SetupFacts): ReadonlySet<SetupStep> => {
  const done = new Set<SetupStep>();

  if (facts.credentials?.some((credential) => credential.status !== "failed") === true)
    done.add("model");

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
 * - "done": finished or closed it. Nothing more is shown.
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

/** First messages to offer on the last step. GitHub ones only when GitHub is connected. */
export const starterPrompts = (github: boolean): ReadonlyArray<string> => [
  "Give me a short tour of what you can do here, then ask what I'm working on.",
  "Search the web for this week's most important AI news and summarize it in five bullets.",
  ...(github
    ? [
        "List the GitHub repositories you can reach and suggest one small, useful improvement for the most active one.",
      ]
    : [
        "Write a small Python script that renames the photos in a folder by the date they were taken.",
      ]),
];
