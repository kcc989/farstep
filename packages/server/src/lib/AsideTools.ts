import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { LookTool } from "../adapter/Pi.ts";
import * as Aside from "./Aside.ts";
import type * as CodeFiles from "./CodeFiles.ts";
import type { Place } from "./WorkTree.ts";
import * as WorkspaceTools from "./WorkspaceTools.ts";

/** The tools of the side chat, when Farstep's own agent answers in it. Each one only reads. */

interface Host {
  /** The code without a container, or null when it has to come from the workspace. */
  readonly code: (
    path: string,
  ) => Effect.Effect<CodeFiles.Reader<RuntimeContext> | null, never, RuntimeContext>;
  /** Run a script in the workspace. */
  readonly sh: (
    script: string,
  ) => Effect.Effect<{ exitCode: number; output: string }, { message: string }, RuntimeContext>;
  /** Why a hook of the project refuses the call, or null. The tool has Claude Code's name. */
  readonly blocked: (
    tool: string,
    input: Schema.JsonObject,
  ) => Effect.Effect<string | null, { message: string }, RuntimeContext>;
  /** The repositories that the thread changes. Empty: it changes none. */
  readonly places: ReadonlyArray<Place>;
  /** Null: the chat's controls do not let its agent search the web without a question. */
  readonly search: ((query: string) => Effect.Effect<string, never, RuntimeContext>) | null;
}

const text = { type: "string" } as const;
const number = { type: "number" } as const;

const Read = Schema.Struct({
  path: Schema.String,
  offset: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number),
});

const Grep = Schema.Struct({
  pattern: Schema.String,
  path: Schema.String,
  glob: Schema.optionalKey(Schema.String),
});

const Glob = Schema.Struct({ pattern: Schema.String, path: Schema.String });
const Changes = Schema.Struct({ path: Schema.optionalKey(Schema.String) });
const Search = Schema.Struct({ query: Schema.String });

const refusedBy = (reason: string) => `A PreToolUse hook blocked it: ${reason}`;

const failed = (said: string): CodeFiles.Said => ({ text: said, failed: true });

const tool = <A>(
  name: string,
  description: string,
  properties: Readonly<Record<string, typeof text | typeof number>>,
  required: ReadonlyArray<string>,
  schema: Schema.Codec<A>,
  run: (args: A) => Effect.Effect<CodeFiles.Said, { message: string }, RuntimeContext>,
): LookTool => ({
  name,
  description,
  parameters: {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  },
  run: (args) =>
    Option.match(Schema.decodeUnknownOption(schema)(args), {
      onNone: () => Effect.succeed(failed(`These arguments do not fit the tool ${name}.`)),
      onSome: (value) =>
        run(value).pipe(Effect.catch((error) => Effect.succeed(failed(error.message)))),
    }),
});

/** `files`: the chat has files to read. */
export const make = (host: Host, files: boolean): ReadonlyArray<LookTool> => {
  /** Without a container when that can be, else with a script in the workspace. */
  const look = (
    path: string,
    input: Schema.JsonObject,
    here: (
      code: CodeFiles.Reader<RuntimeContext>,
    ) => Effect.Effect<CodeFiles.Said, CodeFiles.Unfit, RuntimeContext>,
    script: string,
  ) =>
    Effect.gen(function* () {
      const no = yield* host.blocked("Read", input);

      if (no !== null) return failed(refusedBy(no));

      const code = yield* host.code(path);

      const found =
        code === null
          ? null
          : yield* here(code).pipe(Effect.catchTag("Unfit", () => Effect.succeed(null)));

      if (found !== null) return found;

      const { exitCode, output } = yield* host.sh(Aside.within(path, script));

      return { text: output === "" ? "No match." : output, failed: exitCode !== 0 };
    });

  const reads = [
    tool(
      "read",
      "Read a text file under /workspace. Text comes with line numbers, which are not part of the file; a folder gives its names; a long file comes in parts, so give offset (the first line) and limit to read on.",
      { path: text, offset: number, limit: number },
      ["path"],
      Read,
      (args) =>
        look(
          args.path,
          args,
          (code) => code.read(args.path, args.offset, args.limit),
          WorkspaceTools.readScript(args.path, args.offset, args.limit),
        ),
    ),
    tool(
      "grep",
      "Search file contents under a folder with an extended regular expression. Returns path:line:text.",
      { pattern: text, path: text, glob: text },
      ["pattern", "path"],
      Grep,
      (args) =>
        look(
          args.path,
          args,
          (code) => code.grep(args.pattern, args.path, args.glob),
          WorkspaceTools.grepScript(args.pattern, args.path, args.glob),
        ),
    ),
    tool(
      "glob",
      "List the files under a folder whose path fits a pattern, such as **/* for all, *.ts at any depth or src/**/*.ts. node_modules is left out.",
      { pattern: text, path: text },
      ["pattern", "path"],
      Glob,
      (args) =>
        look(
          args.path,
          args,
          (code) => code.glob(args.pattern, args.path),
          WorkspaceTools.globScript(args.pattern, args.path),
        ),
    ),
    ...(host.places.length === 0
      ? []
      : [
          tool(
            "changes",
            "What this thread changed in its repositories, also what is not committed yet. Without a path: the files, with the number of lines. With one, relative to the repository: the diff of that file or folder.",
            { path: text },
            [],
            Changes,
            (args) =>
              Effect.gen(function* () {
                const no = yield* host.blocked("Read", args);

                if (no !== null) return failed(refusedBy(no));

                const script = Aside.changesScript(host.places, args.path ?? null);
                const { exitCode, output } = yield* host.sh(script);

                return { text: output, failed: exitCode !== 0 };
              }),
          ),
        ]),
  ];

  return [
    ...(files ? reads : []),
    ...(host.search === null ? [] : [searchTool(host, host.search)]),
  ];
};

/** Only a search: an address that the model opens could carry a part of the code away. */
const searchTool = (host: Host, search: NonNullable<Host["search"]>) =>
  tool(
    "web_search",
    "Search the web for current information. Returns a short summary and the source links. Cite the sources you use as markdown links.",
    { query: text },
    ["query"],
    Search,
    (args) =>
      Effect.gen(function* () {
        const no = yield* host.blocked("WebSearch", args);

        return no === null
          ? { text: yield* search(args.query), failed: false }
          : failed(refusedBy(no));
      }),
  );
