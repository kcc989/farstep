import { INSTRUCTIONS_TARGET } from "@farstep/contract/AgentEdit";
import { AutomationId, CredentialId } from "@farstep/contract/Ids";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AgentEdits from "../../packages/server/src/lib/AgentEdits.ts";
import { ARTIFACTS_SERVER } from "../../packages/server/src/lib/Artifacts.ts";
import * as ArtifactsMcp from "../../packages/server/src/lib/ArtifactsMcp.ts";
import * as History from "../../packages/server/src/lib/History.ts";
import * as Learn from "../../packages/server/src/lib/Learn.ts";
import * as Memory from "../../packages/server/src/lib/Memory.ts";
import * as MemoryMcp from "../../packages/server/src/lib/MemoryMcp.ts";
import * as OwnerTools from "../../packages/server/src/lib/OwnerTools.ts";
import { PROJECT_SERVER, QUIET_TOOL, toolsFor } from "../../packages/server/src/lib/ProjectMcp.ts";
import * as RareTools from "../../packages/server/src/lib/RareTools.ts";
import * as Report from "../../packages/server/src/lib/Report.ts";
import {
  forwardedText,
  noteProblem,
  routeLimit,
  routesFull,
  threadPage,
} from "../../packages/server/src/lib/Routing.ts";
import { CARD } from "../route-eval/merging.ts";
import { covers, HOUR, REPO, summariesOf, type Thread, type World, ZONE } from "./world.ts";

/**
 * Farstep's tools over the world of a story. Settings, automations, questions and `customize` run
 * the server's own code (`OwnerTools.call`, `AgentEdits.call`) with the world as their storage.
 * Threads, changes and memory are played here, in the words of the server.
 */

export type Kind = "orchestrator" | "worker";

export interface Call {
  readonly name: string;
  readonly args: Schema.JsonObject;
  readonly text: string;
  readonly isError: boolean;
}

/** One turn of the agent, as the tools see it. */
export interface Turn {
  readonly kind: Kind;
  /** The worker's own thread. */
  readonly self: string | null;
  /** The owner's message, which goes to threads word for word. Empty when none started the turn. */
  readonly words: string;
  /** The event that started it. The history ends before it. */
  readonly start: number;
  readonly calls: Array<Call>;
  report: typeof Report.Submitted.Type | null;
}

interface Answer {
  readonly text: string;
  readonly isError: boolean;
}

const ok = (text: string): Answer => ({ text, isError: false });

const fail = (text: string): Answer => ({ text, isError: true });

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: the runtime context is for calls to Cloudflare, and nothing here makes one.
  Effect.runPromise(effect as Effect.Effect<A>);

const cardFor = (world: World, tool: string, input: string) => {
  if (!world.cards.some((card) => card.open && card.tool === tool && card.input === input))
    world.cards.push({ tool, input, open: true });
};

const keyOf = (tool: string, input: string) => `${tool}|${input}`;

/** What `OwnerTools` needs, on the world. */
const ownerDeps = (world: World): OwnerTools.Deps => ({
  now: () => world.now,
  timeZone: Effect.succeed(ZONE),
  feedbackAddress: Effect.succeed(null),
  extensions: Effect.succeed([]),
  lookAtExtension: () => Effect.succeed("GitHub answered 404: Not Found"),
  installExtension: () => Effect.void,
  removeExtension: () => Effect.void,
  remind: (minutes, note) =>
    Effect.sync(() => {
      if (minutes < 5 || minutes > 43_200) return "Give 5 to 43200 minutes.";

      world.wakes.push({ at: world.now + minutes * 60_000, note });

      return null;
    }),
  automations: Effect.sync(() => world.automations),
  saveAutomation: (id, draft) =>
    Effect.sync(() => {
      const before = world.automations.find((item) => item.id === id);

      const saved = {
        runs: 0,
        lastRunAt: null,
        lastThreadId: null,
        lastError: null,
        by: "agent" as const,
        createdAt: world.now,
        enabled: true,
        ...before,
        ...draft,
        id: id ?? AutomationId.make(`aut_${world.automations.length + 1}`),
      };

      world.automations = [...world.automations.filter((item) => item !== before), saved];

      return saved;
    }),
  setAutomation: (id, enabled) =>
    Effect.sync(() => {
      const found = world.automations.find((item) => item.id === id);

      if (found === undefined) return null;

      const saved = { ...found, enabled };

      world.automations = world.automations.map((item) => (item === found ? saved : item));

      return saved;
    }),
  deleteAutomation: (id) =>
    Effect.sync(() => {
      world.automations = world.automations.filter((item) => item.id !== id);

      return null;
    }),
  automationRuns: () => Effect.succeed([]),
  mcpEvents: () => Effect.succeed("No MCP server is connected to this project."),
  project: Effect.sync(() => ({
    name: "Splitly",
    instructions: world.setup.get(INSTRUCTIONS_TARGET) ?? "",
    repositories: [{ slug: REPO, defaultBranch: "main" }],
    mergeMethod: "auto" as const,
    model: null,
  })),
  place: Effect.succeed({ account: null, on: false }),
  setDeploys: () => Effect.void,
  merges: Effect.sync(() => ({
    rules: world.rules,
    grant:
      world.grant === null || world.grant.until <= world.now
        ? null
        : { ...world.grant, by: null, at: world.now },
  })),
  saveRule: ({ repository, rule }) =>
    Effect.sync(() => {
      if (repository === null && rule !== null) world.rules = { ...world.rules, project: rule };
    }),
  saveThreadLimit: () => Effect.void,
  saveMergeMethod: () => Effect.void,
  reviewAgents: Effect.sync(() => world.reviewers),
  saveReviewAgent: (next) =>
    Effect.sync(() => {
      world.reviewers = world.reviewers.some(({ id }) => id === next.id)
        ? world.reviewers.map((agent) => (agent.id === next.id ? next : agent))
        : [...world.reviewers, next];

      return world.reviewers;
    }),
  deleteReviewAgent: (gone) =>
    Effect.sync(() => {
      world.reviewers = world.reviewers.filter(({ id }) => id !== gone.id);
    }),
  modelNamed: (name) =>
    Effect.succeed(
      /opus/i.test(name)
        ? { credentialId: CredentialId.make("claude"), model: "claude-opus-5-6" }
        : /sonnet/i.test(name)
          ? { credentialId: CredentialId.make("claude"), model: "claude-sonnet-5-6" }
          : `No model of the owner's accounts fits "${name}".`,
    ),
  setupNamed: () => Effect.succeed("The models cannot be changed here."),
  saveDefaults: () => Effect.void,
  runNotes: Effect.succeed([]),
  saveRunNotes: () => Effect.void,
  learning: Effect.succeed(true),
  setLearning: () => Effect.void,
  environment: Effect.sync(() => world.environment),
  newEnvironment: () => world.environment,
  editEnvironment: (edit) =>
    Effect.sync(() => {
      const next = edit(world.environment);

      if (Schema.is(Schema.String)(next)) return next;

      world.environment = next;

      return null;
    }),
  allowHosts: (hosts) =>
    Effect.sync(() => {
      world.environment = {
        ...world.environment,
        allowedHosts: [...world.environment.allowedHosts, ...hosts],
      };
    }),
  approve: (tool, input) =>
    Effect.sync(() => {
      if (world.approved.delete(keyOf(tool, input))) return { ok: true as const };

      cardFor(world, tool, input);

      return { ok: false as const, message: CARD };
    }),
  said: (_tool, input) =>
    Effect.sync(() => {
      const until = Date.parse(/"until":"([^"]+)"/.exec(input)?.[1] ?? "");
      const { allPaths = false, grantHours, settings = [] } = world.allowed;

      const allowed = Number.isNaN(until)
        ? settings.some((words) => words.test(input))
        : grantHours !== undefined &&
          until <= world.now + grantHours * HOUR + 120_000 &&
          (allPaths || !input.includes('"allPaths":true'));

      return allowed ? "the owner's words" : null;
    }),
  grantMerges: (until, allPaths) =>
    Effect.sync(() => {
      world.grant = { until, allPaths };
    }),
  endGrant: Effect.sync(() => {
    world.grant = null;
  }),
  ask: (question, options) =>
    Effect.sync(() => {
      const labels = options.map(({ label }) => `[${label}]`).join(" ");

      cardFor(world, "ask_owner", `${question} ${labels}`.trim());

      return null;
    }),
  openAsks: Effect.sync(() =>
    world.cards.flatMap((card, index) =>
      card.open ? [{ id: String(index), question: card.input }] : [],
    ),
  ),
  withdraw: (id) =>
    Effect.sync(() => {
      const card = world.cards[Number(id)];

      if (card !== undefined) card.open = false;
    }),
  react: () => Effect.succeed(null),
  share: () => Effect.succeed(null),
});

/** Saves an edit that the owner agreed to. */
export const applyEdit = (world: World, target: string, after: string | null) => {
  if (after === null) world.setup.delete(target);
  else world.setup.set(target, after);
};

const editDeps = (world: World): AgentEdits.Deps => ({
  list: Effect.sync(() => ({
    targets: [...world.setup].flatMap(([target, text]) => (text === "" ? [] : [target])),
    edits: world.edits.toReversed(),
  })),
  read: (target) => Effect.sync(() => world.setup.get(target) ?? null),
  customize: ({ after, everywhere, reason, target }) =>
    Effect.sync(() => {
      const before = world.setup.get(target) ?? null;
      const asks = AgentEdits.asksOf(target, after, before, everywhere);

      const edit = AgentEdits.titled({
        id: `edit_${world.edits.length + 1}`,
        at: world.now,
        threadId: "chat",
        threadTitle: "Project chat",
        title: "",
        target,
        reason,
        asks,
        state: asks === null ? "applied" : "proposed",
        patch: AgentEdits.patchOf(before, after),
      });

      world.edits.push({ ...edit, after });

      if (asks === null) applyEdit(world, target, after);

      return { ok: true as const, edit };
    }),
});

const OWNER_TOOLS = new Set([
  "wake_me",
  "automation_list",
  "automation_create",
  "automation_update",
  "automation_runs",
  "settings_read",
  "merge_grant",
  OwnerTools.SETTINGS_TOOL,
  OwnerTools.NETWORK_TOOL,
  "secret_request",
  OwnerTools.WITHDRAW_TOOL,
  OwnerTools.REACT_TOOL,
  "share_files",
  "ask_owner",
]);

/* ---------- threads and changes ---------- */

const HANDOFFS = new Set(["start_thread", "message_thread"]);

const handedOff = (turn: Turn) =>
  turn.calls.filter(({ isError, name }) => HANDOFFS.has(name) && !isError).length;

type Text = (key: string) => string;

/** What a thread gets with this call. A string is why the call fails. */
const given = (turn: Turn, text: Text, own: string) => {
  const limit = routeLimit(turn.words !== "");

  if (handedOff(turn) >= limit) return { problem: routesFull(limit) };

  if (turn.kind === "worker")
    return text(own) === "" ? { problem: `Give ${own}.` } : { message: text(own) };

  const note = text("note");
  const problem = noteProblem(note, turn.words !== "");

  return problem === null
    ? { message: turn.words === "" ? note : forwardedText(turn.words, { note }) }
    : { problem };
};

const startThread = (world: World, turn: Turn, text: Text) => {
  if (text("title") === "") return fail("Give a title.");

  const { message, problem } = given(turn, text, "task");

  if (message === undefined) return fail(problem ?? "");

  const id = `thr_new${world.threads.filter(({ isNew }) => isNew).length + 1}`;

  world.threads.push({
    id,
    title: text("title"),
    state: "Working",
    report: null,
    got: [message],
    notes: [text("note")],
    said: [],
    change: null,
    at: world.now,
    isNew: true,
  });

  return ok(`Started the thread "${text("title")}" (id ${id}). The chat shows it.`);
};

const messageThread = (world: World, turn: Turn, args: Schema.JsonObject, text: Text) => {
  const to = text("to");
  const question = args["question"] === true;

  if (turn.kind === "worker" && to === "project") return ok("Sent.");

  const thread = world.threads.find(({ id }) => id === to);

  if (thread === undefined) return fail(`Not sent: no worker thread has the id ${to}`);

  if (question && thread.state === "Resolved")
    return fail("Not sent: the thread is resolved. Answer the owner yourself.");

  const { message, problem } = given(turn, text, "text");

  if (message === undefined) return fail(problem ?? "");

  thread.got.push(message);
  thread.notes.push(text("note"));

  if (!question) {
    thread.state = "Working";
    thread.at = world.now;
  }

  return ok(
    question ? "Sent. The thread answers in this chat itself." : "Sent. The chat shows it.",
  );
};

const controlThread = (world: World, id: string, action: string, title: string) => {
  const thread = world.threads.find((item) => item.id === id);

  if (thread === undefined) return fail(`This project has no worker thread with the id ${id}.`);

  if (action === "" && title === "") return fail("Give an action or a title.");

  if (title !== "") thread.title = title;

  if (action === "stop") {
    if (thread.state !== "Working") return ok("Nothing to stop: it does no work now.");

    thread.state = "Idle";
  }

  if (action === "resolve") thread.state = "Resolved";

  if (action === "reopen") thread.state = "Idle";

  thread.at = world.now;

  return ok(`The thread "${thread.title}": done.`);
};

const ago = (world: World, at: number) => {
  const minutes = Math.round((world.now - at) / 60_000);

  return minutes < 90 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`;
};

const readThread = (world: World, thread: Thread) =>
  ok(
    [
      `${thread.id} "${thread.title}"`,
      `State: ${thread.state}`,
      thread.report ?? "No report yet.",
      `Messages, newest last (the last one ${ago(world, thread.at)}):`,
      ...thread.got.map((text) => `Task: ${text}`),
      ...thread.said.map((text) => `Agent: ${text}`),
    ].join("\n\n"),
  );

const nameOf = ({ change }: Thread) => `${REPO}#${change?.number}`;

const changeOf = (world: World, turn: Turn, wanted: string) => {
  const number = /(?:#|\/pull\/)(\d+)/.exec(wanted)?.[1];

  return world.threads.find(
    ({ change, id }) =>
      id === (wanted === "" ? turn.self : wanted) ||
      (number !== undefined && change?.number === Number(number)),
  );
};

const mergeChange = (world: World, turn: Turn, thread: Thread, stop: boolean) => {
  const { change } = thread;

  if (change === null) return fail(`The thread "${thread.title}" has no change.`);

  if (change.state === "merged") return fail(`${nameOf(thread)} is merged already.`);

  if (stop) {
    change.queued = false;
    change.held = true;

    return ok(
      `${nameOf(thread)} does not merge now: it is out of the merge queue, and no card asks for it. It merges only when the owner asks again.`,
    );
  }

  if (change.checks === "failed") return fail("A check failed. The thread must repair it first.");

  const input = JSON.stringify({ change: nameOf(thread), title: thread.title });

  if (
    !covers(world, world.allowed.merge, thread) &&
    !world.approved.delete(keyOf("change_merge", input))
  ) {
    world.refused.push(thread.title);
    cardFor(world, "change_merge", input);

    return fail(CARD);
  }

  change.queued = true;
  change.held = false;

  return ok(
    turn.self === thread.id
      ? "The owner asked for this merge in words. The change merges after this turn, when its checks pass: end your turn now, and change nothing more."
      : `The owner asked for this merge in words. It is in the merge queue, which waits for its checks and then merges it. The thread "${thread.title}" shows the result. Do not wait for it.`,
  );
};

const changeTool = (
  world: World,
  turn: Turn,
  name: string,
  args: Schema.JsonObject,
  text: Text,
): Answer => {
  if (name === "change_list") {
    const open = world.threads.filter(({ change }) => change?.state === "open");

    return ok(
      open.length === 0
        ? "No change is open."
        : open
            .map((thread) => `- ${nameOf(thread)} ${thread.title} (thread ${thread.id})`)
            .join("\n"),
    );
  }

  const thread = changeOf(world, turn, text("change"));

  if (thread?.change === null || thread?.change === undefined)
    return fail(`There is no change ${text("change")}.`);

  const { checks, files, held, queued, state } = thread.change;

  if (name === "change_merge") return mergeChange(world, turn, thread, args["stop"] === true);

  if (name === "ci_status") return ok(`The checks: ${checks}.`);

  if (name === "change_diff")
    return ok(files.map((file) => `diff --git a/${file} b/${file}\n(changed)`).join("\n"));

  if (name === "change_read")
    return ok(
      `${nameOf(thread)} "${thread.title}": ${state}. Checks: ${checks}. No review has an open finding.\n${queued ? "It is in the merge queue.\n" : ""}${held ? "It was taken out of the merge queue.\n" : ""}Files: ${files.join(", ")}\n\n${thread.report ?? ""}`,
    );

  return ok("Done.");
};

/* ---------- memory ---------- */

const remember = (world: World, text: Text) => {
  const line = Learn.rememberedOf({
    text: text("text"),
    file: text("file") === "" ? undefined : text("file"),
    replaces: text("replaces") === "" ? undefined : text("replaces"),
  });

  if ("refused" in line) return fail(line.refused);

  const { add = [], path, remove = [] } = line;
  const before = world.memory.get(path) ?? "";
  const kept = before.split("\n").filter((old) => !remove.some((gone) => old.includes(gone)));

  world.memory.set(path, [...kept, ...add.map((item) => `- ${item}`)].join("\n").trim());

  return ok("Saved.");
};

const memoryTool = (world: World, name: string, text: Text) => {
  const path = text("path") === "" ? "MEMORY.md" : text("path");
  const now = world.memory.get(path) ?? "";
  const content = [text("content"), text("text")].find((item) => item !== "") ?? "";

  if (name === "memory_append") world.memory.set(path, `${now}\n${content}`.trim());
  else if (name === "memory_create") world.memory.set(path, content);
  else if (name === "memory_delete") world.memory.delete(path);
  else if (name === "memory_str_replace") {
    const next = Memory.replaceOnce(path, now, text("old_str"), text("new_str"));

    if (!next.ok) return fail(next.reason);

    world.memory.set(path, next.content);
  } else
    return ok(
      [...world.memory]
        .map(([file, all]) => `${file}:\n${all === "" ? "(empty)" : all}`)
        .join("\n\n"),
    );

  return ok("Saved.");
};

/* ---------- one call ---------- */

const projectTool = async (
  world: World,
  turn: Turn,
  name: string,
  args: Schema.JsonObject,
): Promise<Answer> => {
  const text: Text = (key) => String(args[key] ?? "").trim();

  if (OWNER_TOOLS.has(name)) {
    const read = Schema.decodeUnknownOption(OwnerTools.Args)(args);

    return Option.isNone(read)
      ? fail("The arguments do not match the tool's schema.")
      : run(OwnerTools.call(ownerDeps(world), name, read.value));
  }

  if (name === "customize" || name === "customize_read") {
    const read = Schema.decodeUnknownOption(AgentEdits.Args)(args);

    return Option.isNone(read)
      ? fail("The arguments do not match the tool's schema.")
      : run(AgentEdits.call(editDeps(world), name, read.value));
  }

  if (/^(?:change|ci)_/.test(name)) return changeTool(world, turn, name, args, text);

  switch (name) {
    case "start_thread":
      return startThread(world, turn, text);
    case "message_thread":
      return messageThread(world, turn, args, text);
    case "stop_thread":
      return controlThread(world, text("threadId"), "stop", "");
    case "thread_update":
      return controlThread(world, text("threadId"), text("action"), text("title"));
    case "thread_list":
      return ok(threadPage(summariesOf(world), text("query"), Number(args["page"] ?? 1)));
    case "thread_read": {
      const thread = world.threads.find(({ id }) => id === text("threadId"));

      return thread === undefined
        ? fail("This project has no thread with that id.")
        : readThread(world, thread);
    }

    case "remember":
      return remember(world, text);
    case "search_history":
      return ok(
        args["event"] === undefined
          ? History.search(world.history, text("query"), turn.start)
          : History.read(world.history, Number(args["event"]), Number(args["page"] ?? 1)),
      );
    case Report.REPORT_TOOL: {
      const read = Schema.decodeUnknownOption(Report.Submitted)(args);

      if (Option.isNone(read)) return fail("The arguments do not match the tool's schema.");

      turn.report = read.value;

      return ok("The report is saved.");
    }

    case QUIET_TOOL:
      return ok("The owner sees nothing of this turn.");
    case "issue_list":
      return ok("No issues.");
    default:
      return fail("This tool does not answer now.");
  }
};

/** Answer one call and keep it. */
export const answer = async (
  world: World,
  turn: Turn,
  server: string,
  name: string,
  args: Schema.JsonObject,
): Promise<Answer> => {
  const result =
    server === PROJECT_SERVER
      ? await projectTool(world, turn, name, args)
      : server === ARTIFACTS_SERVER
        ? ok("Saved as version 1. The owner has a card that opens it.")
        : memoryTool(world, name, (key) => String(args[key] ?? ""));

  turn.calls.push({ name, args, ...result });

  return result;
};

/** The tools of a server, with the mark on those that Claude Code has from the start. */
export const listOf = (server: string, turn: Turn) =>
  RareTools.marked(
    server,
    server === PROJECT_SERVER
      ? toolsFor({ threadId: turn.self ?? "chat", kind: turn.kind })
      : server === ARTIFACTS_SERVER
        ? ArtifactsMcp.TOOLS.filter(({ name }) => name === "document_write")
        : MemoryMcp.TOOLS,
    turn.kind,
  );
