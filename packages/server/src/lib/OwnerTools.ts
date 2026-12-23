import { type Environment, NetworkAccess, parseEnv } from "@farstep/contract/Environment";
import type { Project } from "@farstep/contract/Project";
import { describeCron, scheduleProblem, type ScheduledTask } from "@farstep/contract/Schedule";
import { MAX_ATTACHMENTS } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Verdict } from "./Approvals.ts";
import { fail, ok, tool } from "./ChangeTools.ts";

/**
 * The tools of the `project` server that deal with time, the project's settings and the
 * owner: reminders, scheduled tasks, the environment, and questions.
 */

type Draft = Pick<ScheduledTask, "title" | "prompt" | "cron" | "timeZone">;

export interface Deps {
  readonly now: () => number;
  /** The zone of the person the thread works for; null when it is not known. */
  readonly timeZone: Effect.Effect<string | null, never, RuntimeContext>;
  /** Wake the calling thread later. A string is why not. */
  readonly remind: (
    minutes: number,
    note: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly schedules: Effect.Effect<ReadonlyArray<ScheduledTask>, never, RuntimeContext>;
  readonly createSchedule: (draft: Draft) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly pauseSchedule: (
    task: ScheduledTask,
    paused: boolean,
  ) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly deleteSchedule: (task: ScheduledTask) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly project: Effect.Effect<
    Pick<Project, "name" | "instructions" | "repositories">,
    never,
    RuntimeContext
  >;
  /** Null: the project uses no environment of its own. */
  readonly environment: Effect.Effect<Environment | null, never, RuntimeContext>;
  readonly saveEnvironment: (next: Environment) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly saveInstructions: (text: string) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Ask the owner, always: the answer holds for exactly this input, once. */
  readonly approve: (tool: string, input: string) => Effect.Effect<Verdict, never, RuntimeContext>;
  /** Put a question to the owner. A string is why not. */
  readonly ask: (
    question: string,
    options: ReadonlyArray<string>,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** The agent's emoji on the message of this turn. A string is why not. */
  readonly react: (
    emoji: string,
    on: boolean,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Show files in the chat, of the workspace or of the project. A string is why not. */
  readonly share: (
    paths: ReadonlyArray<string>,
    note: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
}

const text = { type: "string" };

export const SETTINGS_TOOL = "settings_update";

export const REACT_TOOL = "react";

export const SHARE_TOOL = "share_files";

/** Tools for every chat, also one that belongs to no project. */
export const CHAT_TOOLS = [
  tool(
    "wake_me",
    "Wake this thread later with a note to yourself. Use it to look at something again; for CI use ci_wait. End your turn after it: never sleep. The number of times a thread may wake itself before the owner writes again is limited.",
    {
      minutes: { type: "number", description: "From now: 5 to 43200 (30 days)." },
      note: { type: "string", description: "What to do then. Self-contained." },
    },
    ["minutes", "note"],
    false,
  ),
  tool("schedule_list", "List the scheduled tasks that repeat.", {}, [], true),
  tool(
    "schedule_create",
    "Create a task that repeats, only when the owner asked for repeated work. In a project each run is a new thread with the prompt; in a chat, a message to it.",
    {
      title: text,
      prompt: { type: "string", description: "The whole task: a run has not seen this chat." },
      cron: { type: "string", description: "Five fields, minute first. At most once an hour." },
      timeZone: {
        type: "string",
        description: "IANA name, such as Europe/London. Omit it for the owner's own time zone.",
      },
    },
    ["title", "prompt", "cron"],
    false,
  ),
  tool(
    "schedule_update",
    "Pause, resume or delete a scheduled task.",
    { id: text, action: { type: "string", enum: ["pause", "resume", "delete"] } },
    ["id", "action"],
    false,
  ),
  tool(
    "ask_owner",
    "Ask the owner one question on a card, with choices to press. Use it for a decision that only the owner can make. End your turn after it: the answer arrives as your next message.",
    {
      question: text,
      options: {
        type: "array",
        items: { type: "string" },
        description: "2 to 6 short choices, your recommendation first. Omit for a free answer.",
      },
    },
    ["question"],
    true,
  ),
  tool(
    REACT_TOOL,
    "Put one emoji on the message you are answering, or take yours off with remove. See the Reactions section of your instructions.",
    {
      emoji: { type: "string", description: "One emoji character, such as 👍." },
      remove: { type: "boolean" },
    },
    ["emoji"],
    // It asks no one for approval.
    true,
  ),
  tool(
    SHARE_TOOL,
    "Show files to the owner in this chat: images as pictures, other files as downloads. Use it for screenshots of what you built or found, and for files that the owner asked for. The owner cannot open paths in your workspace, so never only name one.",
    {
      paths: {
        type: "array",
        items: { type: "string" },
        description: `1 to ${MAX_ATTACHMENTS} files: paths in your workspace, such as /tmp/page.png, or paths of project files.`,
      },
      note: { type: "string", description: "One line on what they show. Optional." },
    },
    ["paths"],
    // Only the people of this chat see it, so it asks no one.
    true,
  ),
];

export const PROJECT_TOOLS = [
  tool(
    "settings_read",
    "Read the project's settings: instructions, repositories and its environment (setup script, network, allowed hosts, names of variables and secrets). Values are never shown.",
    {},
    [],
    true,
  ),
  tool(
    SETTINGS_TOOL,
    "Change the project's instructions or its environment. The owner is always asked first. Give only what changes. Never put a key or password in a variable: use secret_request.",
    {
      instructions: { type: "string", description: "Replaces the project's instructions." },
      setupScript: { type: "string", description: "Replaces the whole setup script." },
      network: { type: "string", enum: ["none", "limited", "full"] },
      packageManagers: { type: "boolean", description: "Allow the package registries." },
      addHosts: { type: "array", items: text, description: "Hosts to allow." },
      removeHosts: { type: "array", items: text },
      setVariables: { type: "object", additionalProperties: text },
    },
    [],
    false,
  ),
  tool(
    "secret_request",
    "Ask the owner to add a secret to the environment. You never see its value: Farstep puts it on requests to its host.",
    {
      name: { type: "string", description: "Such as STRIPE_API_KEY." },
      host: { type: "string", description: "The host that needs it, such as api.stripe.com." },
      reason: text,
    },
    ["name", "host", "reason"],
    true,
  ),
];

export const Args = Schema.Struct({
  minutes: Schema.optional(Schema.Finite),
  note: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  cron: Schema.optional(Schema.String),
  timeZone: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  action: Schema.optional(Schema.Literals(["pause", "resume", "delete"])),
  question: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(Schema.String)),
  paths: Schema.optional(Schema.Array(Schema.String)),
  instructions: Schema.optional(Schema.String),
  setupScript: Schema.optional(Schema.String),
  network: Schema.optional(NetworkAccess),
  packageManagers: Schema.optional(Schema.Boolean),
  addHosts: Schema.optional(Schema.Array(Schema.String)),
  removeHosts: Schema.optional(Schema.Array(Schema.String)),
  setVariables: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  name: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  emoji: Schema.optional(Schema.String),
  remove: Schema.optional(Schema.Boolean),
});

type Args = typeof Args.Type;

/** Scheduled tasks a project may hold before its agents may not add more. */
const SCHEDULE_LIMIT = 10;

const HOUR_MS = 3_600_000;

const createSchedule = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const draft: Draft = {
      title: (args.title ?? "").trim().slice(0, 200),
      prompt: (args.prompt ?? "").trim(),
      cron: (args.cron ?? "").trim().replace(/\s+/g, " "),
      timeZone: (args.timeZone ?? "").trim() || ((yield* deps.timeZone) ?? "UTC"),
    };

    if (draft.title === "" || draft.prompt === "") return fail("Give a title and a prompt.");

    const problem = scheduleProblem(draft.cron, draft.timeZone, deps.now(), HOUR_MS);

    if (problem !== null) return fail(problem);

    if ((yield* deps.schedules).length >= SCHEDULE_LIMIT)
      return fail(
        `There are ${SCHEDULE_LIMIT} scheduled tasks, which is the limit for agents. Delete one, or ask the owner.`,
      );

    yield* deps.createSchedule(draft);

    return ok(`Scheduled "${draft.title}": ${describeCron(draft.cron)}, ${draft.timeZone}.`);
  });

const updateSchedule = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const task = (yield* deps.schedules).find((item) => item.id === args.id);

    if (task === undefined) return fail(`No scheduled task has the id ${args.id ?? ""}.`);

    if (args.action === "delete") {
      yield* deps.deleteSchedule(task);

      return ok(`Deleted "${task.title}".`);
    }

    yield* deps.pauseSchedule(task, args.action === "pause");

    return ok(`"${task.title}" is ${args.action === "pause" ? "paused" : "on"}.`);
  });

const readSettings = (deps: Deps) =>
  Effect.gen(function* () {
    const project = yield* deps.project;
    const environment = yield* deps.environment;

    const about = [
      `Project: ${project.name}`,
      `Instructions:\n${project.instructions || "(none)"}`,
      `Repositories: ${project.repositories.map((repo) => repo.slug).join(", ") || "(none)"}`,
    ];

    if (environment === null)
      return ok([...about, "Environment: none is set, so the defaults apply."].join("\n\n"));

    const names = parseEnv(environment.envVars).vars.map((item) => item.name);

    return ok(
      [
        ...about,
        `Environment: ${environment.name}`,
        `Network: ${environment.network}${environment.network === "limited" ? `, package registries ${environment.packageManagers ? "allowed" : "blocked"}, allowed hosts: ${environment.allowedHosts.join(", ") || "(none)"}` : ""}`,
        `Variables (names only): ${names.join(", ") || "(none)"}`,
        `Secrets (names and hosts only): ${environment.secrets.map((secret) => `${secret.name} for ${secret.host}`).join(", ") || "(none)"}`,
        `Setup script:\n${environment.setupScript || "(none)"}`,
      ].join("\n\n"),
    );
  });

const HOST = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/**
 * A value as .env text that `parseEnv` reads back as it was, or null. A quoted value ends at
 * the first quote of its kind, so one with both kinds cannot be written.
 */
const envLine = (name: string, value: string) => {
  if (!value.includes("'") && !value.includes("\r")) return `${name}='${value}'`;

  if (value.includes('"')) return null;

  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll("$", "\\$")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");

  return `${name}="${escaped}"`;
};

/** The environment with a call's changes, or why the call is not possible. */
export const changed = (environment: Environment, args: Args): Environment | string => {
  const added = args.addHosts ?? [];
  const wrong = added.find((host) => !HOST.test(host));

  if (wrong !== undefined) return `${wrong} is not a host name.`;

  const variables = Object.entries(args.setVariables ?? {});
  const lines = variables.map(([name, value]) => envLine(name, value));

  if (lines.includes(null)) return "A variable's value cannot hold both kinds of quotes.";

  const envVars = [
    ...(environment.envVars.trim() === "" ? [] : [environment.envVars.trimEnd()]),
    ...lines,
  ].join("\n");

  const problem = parseEnv(envVars).errors[0];

  if (variables.length > 0 && problem !== undefined) return `The variables: ${problem}`;

  const removed = new Set(args.removeHosts ?? []);

  return {
    ...environment,
    setupScript: args.setupScript ?? environment.setupScript,
    network: args.network ?? environment.network,
    packageManagers: args.packageManagers ?? environment.packageManagers,
    allowedHosts: [...new Set([...environment.allowedHosts, ...added])].filter(
      (host) => !removed.has(host),
    ),
    envVars: variables.length === 0 ? environment.envVars : envVars,
  };
};

const updateSettings = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const { instructions, ...rest } = args;

    const change = {
      setupScript: rest.setupScript,
      network: rest.network,
      packageManagers: rest.packageManagers,
      addHosts: rest.addHosts,
      removeHosts: rest.removeHosts,
      setVariables: rest.setVariables,
    };

    const touches = Object.values(change).some((value) => value !== undefined);

    if (!touches && instructions === undefined) return fail("Give at least one change.");

    const environment = touches ? yield* deps.environment : null;

    if (touches && environment === null)
      return fail(
        "The project has no environment of its own. Ask the owner to choose or create one in the project's settings.",
      );

    const next = environment === null ? null : changed(environment, args);

    if (Schema.is(Schema.String)(next)) return fail(next);

    // An environment can serve several projects: the owner sees which one changes.
    const verdict = yield* deps.approve(
      SETTINGS_TOOL,
      JSON.stringify({ environment: environment?.name, ...change, instructions }),
    );

    if (!verdict.ok) return fail(verdict.message);

    if (next !== null) yield* deps.saveEnvironment(next);

    if (instructions !== undefined) yield* deps.saveInstructions(instructions);

    return ok("Saved. A workspace that runs already keeps its setup; new ones get the change.");
  });

const requestSecret = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const name = (args.name ?? "").trim();
    const host = (args.host ?? "").trim();
    const environment = yield* deps.environment;

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !HOST.test(host))
      return fail("Give a name such as STRIPE_API_KEY and a host such as api.stripe.com.");

    if (environment?.secrets.some((secret) => secret.name === name && secret.host === host))
      return ok(`${name} is set for ${host}. Send requests there with no key: Farstep adds it.`);

    const problem = yield* deps.ask(
      `Add the secret ${name} for ${host} in the ${environment === null ? "project's environment (it has none yet)" : `environment "${environment.name}"`}, under Settings. Do not type the value in this chat. ${(args.reason ?? "").trim()}`,
      ["I added it", "Go on without it"],
    );

    return problem === null ? ok(ASKED) : fail(problem);
  });

const ASKED =
  "The owner has the question. End your turn now; the answer arrives as your next message.";

const OPTIONS_LIMIT = 6;

/** Run one of these tools. */
export const call = (deps: Deps, name: string, args: Args) =>
  Effect.gen(function* () {
    switch (name) {
      case "wake_me": {
        const note = (args.note ?? "").trim();

        if (note === "" || args.minutes === undefined) return fail("Give minutes and a note.");

        const problem = yield* deps.remind(args.minutes, note.slice(0, 4000));

        return problem === null
          ? ok(`This thread wakes in ${Math.round(args.minutes)} minutes. End your turn now.`)
          : fail(problem);
      }

      case "schedule_list": {
        const tasks = yield* deps.schedules;

        return ok(
          tasks.length === 0
            ? "No scheduled tasks."
            : tasks
                .map(
                  (task) =>
                    `- ${task.id} "${task.title}": ${describeCron(task.cron)}, ${task.timeZone}${task.paused ? ", paused" : ""}`,
                )
                .join("\n"),
        );
      }

      case "schedule_create":
        return yield* createSchedule(deps, args);

      case "schedule_update":
        return yield* updateSchedule(deps, args);

      case "settings_read":
        return yield* readSettings(deps);

      case SETTINGS_TOOL:
        return yield* updateSettings(deps, args);

      case "secret_request":
        return yield* requestSecret(deps, args);

      case REACT_TOOL: {
        const problem = yield* deps.react((args.emoji ?? "").trim(), args.remove !== true);

        return problem === null ? ok("Done.") : fail(problem);
      }

      case SHARE_TOOL: {
        const paths = [...new Set((args.paths ?? []).map((path) => path.trim()))].filter(
          (path) => path !== "",
        );

        if (paths.length === 0) return fail("Give paths.");

        if (paths.length > MAX_ATTACHMENTS) return fail(`Give at most ${MAX_ATTACHMENTS} files.`);

        const problem = yield* deps.share(paths, (args.note ?? "").trim());

        return problem === null
          ? ok("The owner sees them in this chat now.")
          : fail(`Nothing was shown. ${problem}`);
      }

      default: {
        const question = (args.question ?? "").trim();

        const options = [...new Set((args.options ?? []).map((item) => item.trim()))].filter(
          (item) => item !== "",
        );

        if (question === "") return fail("Give a question.");

        if (options.length > OPTIONS_LIMIT) return fail(`Give at most ${OPTIONS_LIMIT} options.`);

        const problem = yield* deps.ask(question.slice(0, 4000), options);

        return problem === null ? ok(ASKED) : fail(problem);
      }
    }
  });
