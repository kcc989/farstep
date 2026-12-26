import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { endsTurn } from "../../packages/server/src/lib/EndTurn.ts";
import { PROJECT_SERVER } from "../../packages/server/src/lib/ProjectMcp.ts";
import { answer, type Call, type Caller } from "./tools.ts";

/** What a model wrote in one step: its text, and the calls beside it. */
export interface Step {
  readonly text: string;
  readonly calls: ReadonlyArray<{ readonly name: string; readonly args: Schema.JsonObject }>;
}

/** What a model wrote in one turn, and its calls with their answers. */
export interface Reply {
  readonly text: string;
  /** What it wrote before or beside its first call. */
  readonly first: string;
  readonly calls: ReadonlyArray<Call>;
}

/**
 * How a harness ends a turn after a call that asks for it. Pi (`every`) does it when no call of
 * the step failed. Claude Code (`any`) always does: its hook runs after each call (bin/end-turn).
 */
export type Ending = "every" | "any";

const ends = ({ args, isError, name }: Call) =>
  !isError && endsTurn({ server: PROJECT_SERVER, tool: name, last: args["last"] === true });

/**
 * One turn over the eval's tools. `take` answers a step and says whether Farstep ends the turn
 * there, so that the model writes nothing more. The eval has no Stop hooks, which would keep a
 * turn going, and it does not see what Claude Code does with the other calls of the last step:
 * it counts them. The tests of the adapters check both harnesses themselves.
 */
export const turnOf = (caller: Caller, ending: Ending) => {
  const texts: Array<string> = [];
  const calls: Array<Call> = [];
  /** The step of the first call. A reaction is no work. */
  let called = Infinity;

  return {
    take: (step: Step) => {
      const answered: Array<Call> = [];

      texts.push(step.text);

      if (step.calls.some(({ name }) => name !== "react"))
        called = Math.min(called, texts.length - 1);

      for (const { args, name } of step.calls) {
        const call = { name, args, ...answer(caller, name, args, calls) };

        answered.push(call);
        calls.push(call);
      }

      const ended =
        answered.length === 0 ||
        (answered.some(ends) && (ending === "any" || !answered.some(({ isError }) => isError)));

      return { answered, ended };
    },
    reply: (): Reply => ({
      text: texts.filter((text) => text.trim() !== "").join("\n\n"),
      first: texts.slice(0, called + 1).join("\n\n"),
      calls,
    }),
  };
};

const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  input: Schema.optional(Schema.JsonObject),
});

const AssistantLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("assistant"),
    message: Schema.Struct({ id: Schema.String, content: Schema.Array(Block) }),
  }),
);

const ResultLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("result"),
    result: Schema.optional(Schema.String),
    is_error: Schema.optional(Schema.Boolean),
    total_cost_usd: Schema.optional(Schema.Number),
    usage: Schema.optional(
      Schema.Struct({
        input_tokens: Schema.Number,
        cache_creation_input_tokens: Schema.optional(Schema.Number),
        cache_read_input_tokens: Schema.optional(Schema.Number),
      }),
    ),
  }),
);

/** How a run of the CLI ended. Null: it broke off. */
export const resultOf = (stdout: string) =>
  stdout
    .split("\n")
    .map((line) => Option.getOrNull(Schema.decodeUnknownOption(ResultLine)(line)))
    .findLast((line) => line !== null) ?? null;

const PREFIX = `mcp__${PROJECT_SERVER}__`;

/** The steps in what `claude -p --output-format stream-json` prints: one line for each block. */
export const stepsOf = (stdout: string): ReadonlyArray<Step> => {
  const messages = new Map<string, Array<typeof Block.Type>>();

  for (const line of stdout.split("\n")) {
    const read = Schema.decodeUnknownOption(AssistantLine)(line);

    if (Option.isNone(read)) continue;

    const { content, id } = read.value.message;

    messages.set(id, [...(messages.get(id) ?? []), ...content]);
  }

  return [...messages.values()].map((blocks) => ({
    text: blocks.flatMap(({ text, type }) => (type === "text" ? [text ?? ""] : [])).join("\n\n"),
    calls: blocks.flatMap(({ input, name, type }) =>
      type === "tool_use" && name?.startsWith(PREFIX) === true
        ? [{ name: name.slice(PREFIX.length), args: input ?? {} }]
        : [],
    ),
  }));
};
