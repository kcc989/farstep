import { type WorkflowList, type WorkflowRun, WorkflowStart } from "@farstep/contract/Workflow";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Result } from "./ChangeTools.ts";
import type * as McpServer from "./McpServer.ts";
import { PROGRAM_GUIDE } from "./WorkflowProgram.ts";
import { type Begun, describe, lineOf, RESULT_TOOL } from "./Workflows.ts";

/** The tools of the `project` server for workflows (Workflows.ts). */

export interface Deps {
  readonly list: Effect.Effect<WorkflowList, never, RuntimeContext>;
  readonly find: (
    runId: string,
  ) => Effect.Effect<
    { readonly run: WorkflowRun; readonly script: string } | null,
    never,
    RuntimeContext
  >;
  readonly resultOf: (
    runId: string,
    agent: number,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly start: (
    asked: WorkflowStart | { readonly script: string; readonly args: string },
  ) => Effect.Effect<Begun, never, RuntimeContext>;
  /** A string is why it was not done. */
  readonly save: (runId: string) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly stop: (runId: string) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly submit: (
    value: Schema.MutableJson,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
}

const runId = { type: "string", description: "The id of a run, such as wfr_…" };

export const TOOLS = [
  {
    name: "workflow_run",
    description: `Start a workflow: a program that starts many agents in steps, and gives you one result. Use it for work with the same steps for many parts, or that needs independent checks: an audit, a large migration, research from several sides. For one or two independent pieces of work, start threads. Each agent costs as much as a thread, so begin with a small part when the size is not known. Give one of: script, for a new program; name, for a saved one; resume, to go on with a run that failed or was stopped, with the results that it has.
The result comes as your next message: end your turn, do not poll. When the owner may want to run it again, save it with workflow_save.
${PROGRAM_GUIDE}`,
    inputSchema: {
      type: "object",
      properties: {
        script: { type: "string", description: "The program." },
        name: { type: "string", description: "The name of a saved workflow." },
        resume: { type: "string", description: "The id of a run that ended." },
        args: { description: "The input that the program has as args: any JSON." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: "workflow_read",
    description:
      "Read about workflows. With no run: the saved ones and the last runs. With a run: its agents, log and result, and its program with script: true. With an agent's number too: that agent's whole result.",
    inputSchema: {
      type: "object",
      properties: {
        run: runId,
        agent: { type: "number" },
        script: { type: "boolean" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "workflow_save",
    description:
      "Keep the program of a run under its name, so that people and agents can run it again with other args. One with the same name is replaced. To share it with others who use the repository, commit it as .farstep/workflows/<name>.js.",
    inputSchema: {
      type: "object",
      properties: { run: runId },
      required: ["run"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: "workflow_stop",
    description: "Stop a run and the agents that work for it.",
    inputSchema: {
      type: "object",
      properties: { run: runId },
      required: ["run"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

/** The tool of an agent whose result must fit a schema. */
export const resultTool = (schema: Schema.JsonObject) => ({
  name: RESULT_TOOL,
  description: "Give your result to the workflow. Call it once, when your work is done.",
  inputSchema: {
    type: "object",
    properties: { result: schema },
    required: ["result"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
});

const RunArgs = Schema.Struct({
  script: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  resume: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Unknown),
});

const ReadArgs = Schema.Struct({
  run: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.Int),
  script: Schema.optional(Schema.Boolean),
});

const OneRun = Schema.Struct({ run: Schema.String });

const Given = Schema.Struct({ result: Schema.MutableJson });

const ok = (text: string): Result => ({ text, isError: false });

const fail = (text: string): Result => ({ text, isError: true });

const WRONG = fail("The arguments do not match the tool's schema.");

const start = (deps: Deps, given: typeof RunArgs.Type) =>
  Effect.gen(function* () {
    const { name, resume, script } = given;

    if ([name, resume, script].filter((item) => item !== undefined).length !== 1)
      return fail("Give one of script, name and resume.");

    const args =
      given.args === undefined
        ? ""
        : Predicate.isString(given.args)
          ? given.args
          : JSON.stringify(given.args);

    const begun = yield* deps.start(
      script !== undefined
        ? { script, args }
        : name !== undefined
          ? WorkflowStart.cases.Saved.make({ name, args })
          : WorkflowStart.cases.Again.make({ runId: resume ?? "", keep: true }),
    );

    if (!begun.ok) return fail(`No workflow was started: ${begun.reason}`);

    return ok(
      `Started the workflow "${begun.run.name}" (run ${begun.run.id}). ${
        begun.noWait === null
          ? "Its result comes to you as your next message. Do what does not depend on it, then end your turn with no report."
          : `Its result does not come to you: ${begun.noWait} Read it with workflow_read.`
      }`,
    );
  });

const read = (deps: Deps, { agent, run, script }: typeof ReadArgs.Type) =>
  Effect.gen(function* () {
    if (run === undefined) {
      const { runs, saved } = yield* deps.list;

      return ok(
        [
          saved.length === 0
            ? "No workflow is saved."
            : `Saved:\n${saved.map((item) => `- ${item.name}: ${item.description}${item.file === undefined ? "" : ` (${item.file})`}`).join("\n")}`,
          runs.length === 0
            ? "No runs yet."
            : `Runs, newest first:\n${runs.map(lineOf).join("\n")}`,
        ].join("\n\n"),
      );
    }

    if (agent !== undefined) {
      const result = yield* deps.resultOf(run, agent);

      return result === null
        ? fail("That agent has no result, or the run has no such agent.")
        : ok(result === "" ? "(none)" : result);
    }

    const found = yield* deps.find(run);

    if (found === null) return fail(`No run has the id ${run}.`);

    return ok(
      script === true ? `${describe(found.run)}\n\nProgram:\n${found.script}` : describe(found.run),
    );
  });

/** Run one of these tools. Null: it is none of them. */
export const call = (deps: Deps, asked: McpServer.ToolCall) =>
  Effect.gen(function* (): Effect.fn.Return<Result | null, never, RuntimeContext> {
    const given = asked.arguments ?? {};

    if (asked.name === "workflow_run") {
      const args = Option.getOrNull(Schema.decodeUnknownOption(RunArgs)(given));

      return args === null ? WRONG : yield* start(deps, args);
    }

    if (asked.name === "workflow_read") {
      const args = Option.getOrNull(Schema.decodeUnknownOption(ReadArgs)(given));

      return args === null ? WRONG : yield* read(deps, args);
    }

    if (asked.name === RESULT_TOOL) {
      const args = Option.getOrNull(Schema.decodeUnknownOption(Given)(given));

      if (args === null) return WRONG;

      const problem = yield* deps.submit(args.result);

      return problem === null ? ok("The result is saved. End your turn now.") : fail(problem);
    }

    if (asked.name !== "workflow_save" && asked.name !== "workflow_stop") return null;

    const args = Option.getOrNull(Schema.decodeUnknownOption(OneRun)(given));

    if (args === null) return WRONG;

    const isSave = asked.name === "workflow_save";
    const problem = yield* (isSave ? deps.save : deps.stop)(args.run);

    if (problem !== null) return fail(problem);

    return ok(
      isSave
        ? "Saved. It is in the Workflows tab of the project chat, and workflow_run starts it by its name."
        : "Stopped.",
    );
  });
