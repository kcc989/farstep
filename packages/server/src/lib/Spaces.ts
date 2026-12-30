/* oxlint-disable anti-slop/no-unknown-returns, anti-slop/no-chained-type-assertions, anti-slop/no-runtime-typeof -- spaceStub forwards any Owner method by name to the right stub; the Proxy keeps the stub's own types (S) for callers. */
import { GENERAL_SCOPE } from "@farstep/contract/Customization";
import { mayOpen, type ProjectSharing } from "@farstep/contract/Project";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { type Caller, FIRST_SPACE } from "./Auth.ts";

/**
 * The organization's space: shared projects live here, and its credentials are the
 * organization's keys. No person has it as their own, so nothing of one person (sign-ins,
 * preferences, general skills, environments) loads in a shared project. A project moves
 * here when it is shared, and never moves back.
 */
export const TEAM_SPACE = "team";

/** A person's own list of projects, or the one of the organization. */
export type ProjectList = "own" | "team";

/** Whether a person has a project of this list. */
export const isListed = (sharing: ProjectSharing | undefined, userId: string, list: ProjectList) =>
  list === "own"
    ? // One that was shared a moment ago can still be on its sharer's list.
      sharing === undefined
    : sharing !== undefined && mayOpen(sharing, userId);

/** Where the projects of a removed person say they are. Nobody has it, and nothing is in it. */
export const CLOSED_SPACE = "closed";

/**
 * Each person has a space: an Owner Durable Object of their own (projects,
 * chats, model sign-ins, environments, preferences, notifications) and a
 * general scope (skills, files and general memory outside any project). The
 * first person's space is the one a one-person deployment always had, so their
 * data stays where it is.
 */

/** The space a request acts in; null outside any (it then fails rather than guess). */
export const CurrentSpace = Context.Reference<string | null>("farstep/CurrentSpace", {
  defaultValue: () => null,
});

/** The person who sent a client request; null for internal calls. */
export const CurrentCaller = Context.Reference<Caller | null>("farstep/CurrentCaller", {
  defaultValue: () => null,
});

export const space: Effect.Effect<string> = Effect.gen(function* () {
  const value = yield* CurrentSpace;

  if (value === null) return yield* Effect.die("no space for this request");

  return value;
});

/** The project id of a space's general scope: "general" for the first space. */
export const generalScope = (spaceName: string) =>
  spaceName === FIRST_SPACE ? GENERAL_SCOPE : `${GENERAL_SCOPE}-${spaceName}`;

/** The memory scope of a space's general memory: null (the old "general") for the first space. */
export const generalMemory = (spaceName: string) =>
  spaceName === FIRST_SPACE ? null : generalScope(spaceName);

/** How the stored names of the other spaces start: a person's id, or a shared project's. */
const OTHER_SPACE = /^(?:u-[0-9a-f]{24}|team-prj-[0-9a-f]{20})-/i;

/**
 * The stored name of a code repository made in a space. The first space uses the plain name,
 * but never one that is the name of another space's repository.
 */
export const codeName = (spaceName: string, name: string) =>
  spaceName !== FIRST_SPACE
    ? `${spaceName.toLowerCase().replaceAll("_", "-")}-${name}`
    : OTHER_SPACE.test(name)
      ? `own-${name}`
      : name;

/**
 * The stored name of a shared project's code repository. The project is in it, so nobody
 * reaches the code of a shared project they are not in by adding its name to theirs.
 */
export const teamCodeName = (projectId: string, name: string) =>
  codeName(`${TEAM_SPACE}-${projectId}`, name);

export const isGeneralScope = (id: string) =>
  id === GENERAL_SCOPE || id.startsWith(`${GENERAL_SCOPE}-`);

/**
 * What the whole deployment shares, kept in the first space's Owner object:
 * share links, the GitHub App, the other Git hosts, the Linear app (not the project where
 * Linear starts a person's work), the provider model lists and the old claim.
 */
const INSTANCE_METHOD =
  /^(cloudflare|forgetCloudflare|shareByToken|shareOf|saveShare|removeShare|providerModels|saveProviderModels|defaultLists|takeDueLists|saveDefaultList|claim|claimed|verify|gitHosts|saveGitHost|forgetGitHost)$|^(github|saveGithub|moveGithub|forgetGithub|noteGithub|startGithub|takeGithub|linear(?!Project)|saveLinear|moveLinear|signOutLinear|forgetLinear|noteLinear|startLinear|takeLinear|linkLinear)/;

export const isInstanceMethod = (name: string) => INSTANCE_METHOD.test(name);

/** Methods that return a Stream, not an Effect. */
const STREAM_METHOD = new Set(["watchNotifications"]);

interface Namespace<S> {
  getByName(name: string): S;
}

/**
 * An Owner stub that acts in the space of the current request (or the one
 * given), except for what the deployment shares, which always goes to the
 * first space. Every call reads the space when it runs, so one stub serves
 * every request.
 */
export const spaceStub = <S extends object>(
  namespace: Namespace<S>,
  current: Effect.Effect<string> = space,
): S => {
  const call = (name: string, args: ReadonlyArray<unknown>) => {
    const target = isInstanceMethod(name) ? Effect.succeed(FIRST_SPACE) : current;

    const invoke = (spaceName: string) => {
      const stub: Record<string, (...params: ReadonlyArray<unknown>) => unknown> =
        // SAFETY: a Durable Object stub exposes each RPC method as a function by name.
        namespace.getByName(spaceName) as unknown as Record<
          string,
          (...params: ReadonlyArray<unknown>) => unknown
        >;

      return stub[name]?.(...args);
    };

    return STREAM_METHOD.has(name)
      ? Stream.unwrap(
          Effect.map(
            target,
            (spaceName) =>
              // SAFETY: the methods in STREAM_METHOD return a Stream.
              invoke(spaceName) as Stream.Stream<unknown>,
          ),
        )
      : Effect.flatMap(
          target,
          (spaceName) =>
            // SAFETY: every other Owner method returns an Effect.
            invoke(spaceName) as Effect.Effect<unknown>,
        );
  };

  const methods = new Map<string, (...args: ReadonlyArray<unknown>) => unknown>();

  // SAFETY: the proxy answers each method name of S with a function of the same arguments
  // that returns the same Effect or Stream, run on the stub of the right space.
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (typeof name !== "string") return undefined;

        const known = methods.get(name);

        if (known !== undefined) return known;

        const method = (...args: ReadonlyArray<unknown>) => call(name, args);

        methods.set(name, method);

        return method;
      },
    },
  ) as S;
};
