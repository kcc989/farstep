import type { FolderAnswer, FolderCall, ThreadFolder } from "@farstep/contract/Folder";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as McpServer from "./McpServer.ts";
import { COMMAND_SECONDS } from "./WorkspaceTools.ts";

/**
 * The built-in `folder` MCP server: the tools of a thread that works in a folder on the person's Mac
 * (docs/mac-folders.md). A call waits here until Farstep for Mac takes it, runs it behind the sandbox of macOS
 * and brings the answer. This side decides nothing about what a call can reach: the Mac does.
 */

export const FOLDER_SERVER = "folder";

/** How long a call waits for the Mac to take it: the app looks for calls every few seconds. */
const TAKEN_WITHIN = "20 seconds";

/** And then for its answer. The app answers in 25 seconds at most, also while a command still runs. */
const ANSWERED_WITHIN = "28 seconds";

/** How long one look of the app waits for a call. */
const LOOK = "20 seconds";

interface Property {
  readonly type: "string" | "number" | "boolean";
  readonly description?: string;
}

type Properties = Readonly<Record<string, Property>>;

const path: Property = {
  type: "string",
  description: "Relative to the folder, such as src/main.ts.",
};

const tool = (
  name: string,
  description: string,
  properties: Properties,
  required: ReadonlyArray<string>,
  readOnlyHint = false,
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint },
});

const text: Property = { type: "string" };
const number: Property = { type: "number" };

export const TOOLS = [
  tool(
    "bash",
    `Run a bash command in the folder on the owner's Mac. Each call is a new shell that starts in the folder. It stops after timeout_seconds (${COMMAND_SECONDS.usual} when not given, ${COMMAND_SECONDS.most} at most). A command that takes longer than a few seconds goes on: you get its id, and \`wait\` gives you the result. It has no network, and reaches no file outside the folder.`,
    { command: text, timeout_seconds: number },
    ["command"],
  ),
  tool(
    "wait",
    "Wait for a command of `bash` that still runs. Gives its result, or says that it still runs: then call it again.",
    { id: text },
    ["id"],
    true,
  ),
  tool("stop", "End a command of `bash` that still runs.", { id: text }, ["id"], true),
  tool(
    "read",
    "Read a file of the folder. Text comes with line numbers, which are not part of the file; a folder gives its names; a long file comes in parts, so give offset (the first line) and limit to read on. A picture (png, jpg, gif, webp) is shown to you.",
    { path, offset: number, limit: number },
    ["path"],
    true,
  ),
  tool(
    "write",
    "Write a whole text file in the folder, creating directories. To change part of a file, use edit.",
    { path, content: text },
    ["path", "content"],
  ),
  tool(
    "edit",
    "Replace old_text with new_text in a file. old_text must be the exact text of the file, without line numbers, and be there once; set replace_all to change every place.",
    { path, old_text: text, new_text: text, replace_all: { type: "boolean" } },
    ["path", "old_text", "new_text"],
  ),
  tool(
    "glob",
    "List the files whose path fits a pattern, such as *.ts at any depth or src/**/*.ts. node_modules and .git are left out.",
    { pattern: text, path },
    ["pattern"],
    true,
  ),
  tool(
    "grep",
    "Search the text of files with an extended regular expression. Gives path:line:text.",
    { pattern: text, path, glob: text },
    ["pattern"],
    true,
  ),
];

const RULED = new Map([
  ["bash", "bash"],
  ["write", "edit"],
  ["edit", "edit"],
]);

const PREFIX = `mcp__${FOLDER_SERVER}__`;

/** The controls key of a folder tool: the same rule holds for a command here and in a workspace. */
export const keyOf = (key: string) =>
  key.startsWith(PREFIX) ? (RULED.get(key.slice(PREFIX.length)) ?? "read") : key;

/** What the agent must know. It comes after its role, which speaks of a workspace. */
export const guide = ({ mac, path: at }: ThreadFolder, worker: boolean) =>
  [
    "# The folder on the owner's Mac",
    `You work in \`${at}\` on "${mac}", the owner's own Mac, with the tools of the "${FOLDER_SERVER}" MCP server. Where other instructions speak of your workspace or of /workspace, they mean this folder.`,
    "- These are the owner's real files, and there is no copy. Look at the state of the folder (such as `git status`) before you change it. Keep work that is not yours, and delete or overwrite nothing that cannot come back unless the owner asked for it.",
    "- macOS keeps every command in this folder. It has no network, no other files, no other apps, and none of the owner's keys. Programs come from macOS, Xcode's tools and Homebrew. You can commit and make branches, but git's settings and hooks, its submodules and its worktrees cannot change, and no repository can be made or copied, also not in `$TMPDIR`. No file can have the name HEAD. When something needs more, say what the owner can run themselves. Do not look for a way around it.",
    "- The Mac has bash 3.2 and the BSD tools, not those of Linux. Temporary files go in `$TMPDIR`, so give `mktemp` a path there.",
    "- When the Mac is not connected, end your turn and say so: Farstep must be open on it, and the Mac awake. The owner can take the folder away at any time.",
    ...(worker
      ? [
          "- This thread has no branch, no pull request and no checks of its own. Commit only when the owner asks. Your report says what you changed in the folder.",
        ]
      : []),
  ].join("\n");

const fail = (message: string): FolderAnswer => ({ text: message, isError: true });

/** The calls of one thread that wait for the Mac. In memory: a restart ends the turn's calls too. */
export const makeCalls = () => {
  interface Open {
    readonly call: FolderCall;
    readonly taken: Deferred.Deferred<void>;
    readonly answer: Deferred.Deferred<FolderAnswer>;
  }

  const open = new Map<string, Open>();
  const queue: Array<string> = [];
  let arrived = Deferred.makeUnsafe<void>();

  const next = () => {
    while (queue.length > 0) {
      const found = open.get(queue.shift() ?? "");

      if (found !== undefined) return found;
    }

    return null;
  };

  return {
    ask: (mac: string, name: string, input: string): Effect.Effect<FolderAnswer> =>
      Effect.gen(function* () {
        const call: FolderCall = { id: crypto.randomUUID(), tool: name, input };
        const taken = yield* Deferred.make<void>();
        const answer = yield* Deferred.make<FolderAnswer>();

        open.set(call.id, { call, taken, answer });
        queue.push(call.id);
        yield* Deferred.succeed(arrived, undefined);
        arrived = Deferred.makeUnsafe();

        return yield* Effect.gen(function* () {
          const there = yield* Effect.raceFirst(
            Effect.as(Deferred.await(taken), null),
            Deferred.await(answer),
          ).pipe(Effect.timeoutOption(TAKEN_WITHIN));

          if (Option.isNone(there))
            return fail(
              `"${mac}" is not connected, so nothing ran. Farstep must be open on it, and the Mac awake.`,
            );

          return yield* Deferred.await(answer).pipe(
            Effect.timeoutOption(ANSWERED_WITHIN),
            Effect.map(
              Option.getOrElse(() =>
                fail(
                  `"${mac}" took the call and then did not answer. Check what it did before you try again.`,
                ),
              ),
            ),
          );
        }).pipe(Effect.ensuring(Effect.sync(() => open.delete(call.id))));
      }),

    /** The next call for the Mac, or null when none came. Each call is given once. */
    take: Effect.gen(function* () {
      let found = next();

      if (found === null) {
        yield* Deferred.await(arrived).pipe(Effect.timeoutOption(LOOK));
        found = next();
      }

      if (found === null) return null;

      yield* Deferred.succeed(found.taken, undefined);

      return found.call;
    }),

    answer: (id: string, given: FolderAnswer) => {
      const found = open.get(id);

      return found === undefined
        ? Effect.void
        : Effect.asVoid(Deferred.succeed(found.answer, given));
    },

    /** The access ended: no call may run any more. */
    close: Effect.suspend(() => {
      queue.length = 0;

      return Effect.forEach(
        [...open.values()],
        ({ answer }) =>
          Deferred.succeed(answer, fail("The owner took the folder away. End your turn.")),
        { discard: true },
      );
    }),
  };
};

export type Calls = ReturnType<typeof makeCalls>;

const Pictures = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      data: Schema.optionalKey(Schema.String),
      mimeType: Schema.optionalKey(Schema.String),
    }),
  ),
});

/** The pictures of a tool's result, for a model that sees them. */
export const picturesOf = (result: Schema.JsonObject) =>
  Option.match(Schema.decodeUnknownOption(Pictures)(result), {
    onNone: () => [],
    onSome: ({ content }) =>
      content.flatMap(({ data, mimeType, type }) =>
        type === "image" && data !== undefined && mimeType !== undefined
          ? [{ type: "image" as const, data, mimeType }]
          : [],
      ),
  });

const Arguments = Schema.fromJsonString(Schema.Unknown);

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (folder: ThreadFolder | null, calls: Calls, body: McpServer.Body) =>
  McpServer.handle(
    {
      name: "farstep-folder",
      tools: Effect.succeed(folder === null ? [] : TOOLS),
      call: (call) =>
        folder === null || !TOOLS.some(({ name }) => name === call.name)
          ? Effect.succeed({ text: "This thread has no such tool.", isError: true })
          : calls.ask(folder.mac, call.name, Schema.encodeSync(Arguments)(call.arguments ?? {})),
    },
    body,
  );
