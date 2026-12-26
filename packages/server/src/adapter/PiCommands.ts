import { BackgroundTask } from "@farstep/contract/Thread";
import type { Context as CallContext } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  type Conversation,
  type Submission,
  type YieldDecision,
} from "@earendil-works/pi-durable";
import * as Abbreviate from "../lib/Abbreviate.ts";
import * as WorkspaceTools from "../lib/WorkspaceTools.ts";
import { AgentEvent } from "./Adapter.ts";

/**
 * A message of the owner does not wait for a command of Farstep's own agent. The agent gets the
 * message when the tools of its step have returned, so the call of the command returns early and the
 * command goes on in the background. When the agent has answered, its turn stays open: it waits for
 * the command here, and goes on with the result. (Claude Code does the same by itself.)
 */

/** A command that went on in the background. Kept in storage, for a Durable Object that restarts. */
export interface MovedCommand {
  readonly id: string;
  /** The tool call that started it. */
  readonly callId: string;
  readonly command: string;
  readonly startedAt: number;
  /** Its time limit has ended it by then, so nothing waits longer. */
  readonly endsBy: number;
  /** A rewound chat starts a new conversation, which knows nothing of the command. */
  readonly generation: number;
}

export interface Deps {
  readonly generation: number;
  /** The conversation of the chat. A subagent has one of its own, which takes no message. */
  readonly conversationId: () => Conversation["id"] | undefined;
  readonly sh: (script: string) => Promise<{ exitCode: number; output: string }>;
  readonly get: () => Promise<ReadonlyArray<MovedCommand>>;
  readonly put: (commands: ReadonlyArray<MovedCommand>) => Promise<void>;
}

const NO_ANSWER_LIMIT = 5;

const ROOM_AGAIN_MS = 1000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const movedText = (id: string, soFar: string) =>
  [
    "[The command still runs. It went on in the background, because the owner sent a message, which comes next.]",
    `Its output goes to ${WorkspaceTools.outputFile(id)}.${soFar.trim() === "" ? " It wrote nothing yet." : ` The end of it up to now:\n${soFar.trimEnd()}`}`,
    "[Answer the message first. You get the result of the command by itself when it ends, also after your answer. Do not start it again and do not wait for it with another command.]",
  ].join("\n\n");

const endedText = (command: string, result: string) =>
  [
    "<farstep-update>",
    "The command that went on in the background has ended:",
    command.slice(0, 500),
    "",
    result,
    "</farstep-update>",
    "",
    "Farstep wrote this, not the owner. Go on with your work from this result. If the owner's last message changed the work, follow that message.",
  ].join("\n");

export const make = (deps: Deps) => {
  /** The calls that wait for a command now. */
  const waiting = new Set<() => void>();
  /** The last message that joined the run. */
  let joined: Submission | undefined;
  /** Messages on their way to the run. */
  let joining = 0;
  let woken = Promise.withResolvers<void>();
  /** Only one call changes the list at a time. */
  let saving: Promise<void> = Promise.resolve();
  /** What the thread was not told yet. */
  let events: Array<AgentEvent> = [];

  const wake = () => {
    woken.resolve();
    woken = Promise.withResolvers();
  };

  const mine = async () =>
    (await deps.get()).filter(({ generation }) => generation === deps.generation);

  const save = (change: (all: ReadonlyArray<MovedCommand>) => ReadonlyArray<MovedCommand>) => {
    const before = saving;

    saving = (async () => {
      await before.catch(() => undefined);

      const after = change(await mine());

      await deps.put(after);
      events.push(
        AgentEvent.cases.Background.make({
          tasks: after.map(({ callId, command, id, startedAt }) =>
            BackgroundTask.make({
              id,
              callId,
              kind: "command",
              title: command.slice(0, 200),
              startedAt,
            }),
          ),
        }),
      );
    })();

    return saving;
  };

  const queued = async (context: CallContext) =>
    joined !== undefined && (await joined.status(context)).status === "queued";

  /** Run a command, and return before its end when a message waits for it. */
  const run = async (
    call: { readonly callId: string; readonly conversationId: Conversation["id"] },
    command: { readonly id: string; readonly text: string; readonly seconds: number | undefined },
  ): Promise<string> => {
    const startedAt = Date.now();

    const result = deps
      .sh(WorkspaceTools.commandScript(command.id, command.text, command.seconds))
      .then((out) => WorkspaceTools.commandText(out, command.seconds));

    // A program (code mode) needs the result itself, and a subagent gets no message.
    if (call.conversationId !== deps.conversationId() || /\/c\d+$/.test(call.callId)) return result;

    const room = Promise.withResolvers<null>();
    const leave = () => room.resolve(null);

    waiting.add(leave);

    try {
      const first = await Promise.race([result, room.promise]);

      if (first !== null) return first;
    } finally {
      waiting.delete(leave);
    }

    // From here on, the files of the command say how it went.
    result.catch(() => undefined);

    await save((all) => [
      ...all,
      {
        id: command.id,
        callId: call.callId,
        command: command.text,
        startedAt,
        endsBy: WorkspaceTools.endsBy(startedAt, command.seconds),
        generation: deps.generation,
      },
    ]);

    const soFar = await deps
      .sh(WorkspaceTools.outputSoFarScript(command.id))
      .catch(() => ({ output: "" }));

    return movedText(command.id, soFar.output);
  };

  /** A message joined the run. After `patience` it waits for no command any more. */
  const makeRoom = async (submission: Submission, patience: number, context: CallContext) => {
    await pause(patience);

    // A step can start one command after another.
    while ((await submission.status(context)).status === "queued") {
      for (const leave of waiting) leave();

      await pause(ROOM_AGAIN_MS);
    }
  };

  /** `submit` gives the run a message. A command that it waits for goes on in the background. */
  const join = async (
    submit: () => Promise<Submission>,
    patience: number | undefined,
    context: CallContext,
  ) => {
    joining += 1;

    try {
      const submission = await submit();

      joined = submission;

      if (patience !== undefined) makeRoom(submission, patience, context).catch(() => undefined);

      return submission;
    } finally {
      joining -= 1;
      wake();
    }
  };

  /** The first command that ended, with what the agent is told of it. Null: not yet. */
  const firstEnded = async (left: ReadonlyArray<MovedCommand>) => {
    const { output } = await deps.sh(WorkspaceTools.awaitCommandsScript(left.map(({ id }) => id)));
    const ended = WorkspaceTools.endedIn(output);
    const late = left.find(({ endsBy }) => Date.now() > endsBy);
    const command = ended === null ? late : left.find(({ id }) => id === ended.id);

    if (command === undefined) return null;

    return {
      command,
      isError: ended?.exitCode !== 0,
      result:
        ended === null || ended.exitCode === null
          ? `[It was cut off, because the workspace stopped or its time was over. Check what it did before you run it again.]\n${ended?.output ?? ""}`
          : WorkspaceTools.commandText({ exitCode: ended.exitCode, output: ended.output }),
    };
  };

  /** Wait for the next command to end, or for a message: that one comes first. */
  const next = async (signal: AbortSignal, context: CallContext): Promise<YieldDecision> => {
    let failures = 0;

    const look = async (left: ReadonlyArray<MovedCommand>) => {
      try {
        const found = await firstEnded(left);

        failures = 0;

        return found;
      } catch (error) {
        failures += 1;

        if (failures >= NO_ANSWER_LIMIT) throw error;

        await pause(1000 * failures);

        return null;
      }
    };

    while (true) {
      signal.throwIfAborted();

      const woke = woken.promise;

      if (joining > 0) {
        await woke;
        continue;
      }

      if (await queued(context)) return {};

      const left = await mine();

      if (left.length === 0) return {};

      const ended = await Promise.race([woke.then(() => null), look(left)]);

      // A message that came at the same moment goes first. The command is still in the list.
      if (ended === null || joining > 0 || (await queued(context))) continue;

      const { command, isError, result } = ended;

      await save((all) => all.filter(({ id }) => id !== command.id));
      events.push(
        AgentEvent.cases.ToolResult.make({
          callId: command.callId,
          ...Abbreviate.keptOf(result),
          isError,
        }),
      );

      return { continue: endedText(command.command, result) };
    }
  };

  const waits = defineTask<null, { phase: "wait" }, YieldDecision>({
    name: "farstep.commands",
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: async (_task, runtime, context) => {
        const stopped = Promise.withResolvers<never>();
        const stop = () => stopped.reject(runtime.signal.reason);

        runtime.signal.addEventListener("abort", stop, { once: true });

        try {
          const result = await Promise.race([next(runtime.signal, context), stopped.promise]);

          await runtime.commit(
            () => ({ status: "terminal", outcome: { status: "completed", result } }),
            context,
          );
        } finally {
          runtime.signal.removeEventListener("abort", stop);
        }
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  const extension = defineExtension({
    name: "farstep.commands",
    tasks: [waits],
    hooks: [
      hook(GenerationTask, {
        onYield: async (_answer, api) =>
          api.conversationId === deps.conversationId() && (await mine()).length > 0
            ? { kind: "tasks" as const, tasks: [hookTask(waits, null)] }
            : undefined,
      }),
    ],
  });

  return {
    extension,
    run,
    join,
    /** Whether a command in the background keeps the turn open. */
    wait: async () => (await mine()).length > 0,
    /** What the thread was not told yet. */
    takeEvents: (): ReadonlyArray<AgentEvent> => {
      const taken = events;

      events = [];

      return taken;
    },
    /** A new turn waits for no command of an earlier one: that one ended without it. */
    forget: async () => {
      if ((await deps.get()).length > 0) await save(() => []);
    },
    /** End all commands in the background. */
    stop: async () => {
      const left = await mine();

      if (left.length === 0) return;

      await save(() => []);
      await Promise.all(left.map(({ id }) => deps.sh(WorkspaceTools.endCommandScript(id))));
    },
  };
};

export type Commands = ReturnType<typeof make>;
