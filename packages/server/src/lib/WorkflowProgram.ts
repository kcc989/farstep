import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode/portable";
import { Effort } from "@farstep/contract/Controls";
import { compile } from "@earendil-works/pi-schema";
import { WORKFLOW_BYTES } from "@farstep/contract/Workflow";
import * as Data from "effect/Data";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/**
 * Runs the program of a workflow. A run can take hours and a program cannot wait so long in the
 * sandbox, so it never waits: each time that an agent ends, the program runs again from its start
 * and gets the results so far, in the order in which they came. With the same time, the same random
 * numbers and the same results it makes the same calls (`sandbox.start`), so it comes back to the
 * place where it was, also after a restart. It has no network, no files and no secrets.
 */

/** What the program gets back for one `agent()`. */
export const Outcome = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: Schema.MutableJson }),
  Schema.Struct({ ok: Schema.Literal(false), message: Schema.String }),
]);

export type Outcome = typeof Outcome.Type;

export interface Settled {
  readonly id: number;
  readonly at: number;
  readonly outcome: Outcome;
}

/** What `agent()` takes beside the prompt. */
export const AgentOptions = Schema.Struct({
  label: Schema.optionalKey(Schema.String),
  phase: Schema.optionalKey(Schema.String),
  /** JSON Schema of the result. */
  schema: Schema.optionalKey(Schema.JsonObject),
  model: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Effort),
  change: Schema.optionalKey(Schema.Boolean),
});

export type AgentOptions = typeof AgentOptions.Type;

export interface Asked {
  /** The number of the call: the same in each replay. */
  readonly id: number;
  readonly prompt: string;
  readonly phase: string | null;
  /** A string is what is wrong with them. */
  readonly options: AgentOptions | string;
}

const Meta = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  phases: Schema.optionalKey(
    Schema.Array(Schema.Union([Schema.String, Schema.Struct({ title: Schema.String })])),
  ),
});

export type End = Data.TaggedEnum<{
  Waits: {};
  Returned: { readonly value: Schema.Json | undefined };
  Failed: { readonly message: string };
  /** The sandbox failed, not the program: the same again can work. */
  Lost: { readonly message: string };
}>;

const End = Data.taggedEnum<End>();

export interface Played {
  readonly name: string;
  readonly description: string;
  readonly phases: ReadonlyArray<string>;
  readonly phase: string | null;
  readonly log: ReadonlyArray<string>;
  readonly asked: ReadonlyArray<Asked>;
  readonly end: End;
}

const LOG_KEPT = 50;
const LINE_LIMIT = 500;
const TIMEOUT_MS = 60_000;

/** On one line, so that the numbers of the lines in an error are those of the program. */
const prelude = (args: string) =>
  `(() => {
let at = null;
const say = (kind, value) => { void farstepNote({ kind, value }); };
const why = (cause) => (cause instanceof Error ? cause.message : String(cause));
Object.defineProperty(globalThis, "farstepMeta", { set: (value) => say("meta", value) });
globalThis.args = ${args === "" ? "undefined" : args};
globalThis.phase = (title) => { at = String(title); say("phase", at); };
globalThis.log = (...parts) => say("log", parts.map((part) => typeof part === "string" ? part : JSON.stringify(part)).join(" "));
globalThis.agent = async (prompt, options = {}) => {
if (typeof prompt !== "string" || prompt.trim() === "") throw new Error("agent() needs a prompt");
return farstepAgent({ prompt, options, phase: options.phase ?? at });
};
globalThis.parallel = (work) => Promise.all(Array.from(work, async (one) => {
try { return await (typeof one === "function" ? one() : one); } catch (cause) { log("A part failed: " + why(cause)); return null; }
}));
globalThis.pipeline = (items, ...steps) => Promise.all(Array.from(items, async (item, index) => {
let value = item;
for (const step of steps) {
try { value = await step(value, item, index); } catch (cause) { log("An item failed: " + why(cause)); return null; }
if (value === null) return null;
}
return value;
}));
})();`.replaceAll("\n", " ");

const META = /^(\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*)export\s+const\s+meta\s*=/;

/** What is wrong with a program before it runs, or null. */
export const programProblem = (script: string) => {
  if (new TextEncoder().encode(script).length > WORKFLOW_BYTES)
    return `The program is longer than ${WORKFLOW_BYTES} bytes.`;

  return META.test(script)
    ? null
    : "The program must start with `export const meta = { name: '...', description: '...' }`.";
};

/** People and agents name a workflow by it, and a file can have it. */
const isName = (name: string) => /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name);

const Call = Schema.Struct({
  prompt: Schema.String,
  options: Schema.Json,
  phase: Schema.NullOr(Schema.String),
});

const Note = Schema.Struct({ kind: Schema.String, value: Schema.Json });

const decodeCall = Schema.decodeUnknownOption(Call);
const decodeJson = Schema.decodeUnknownOption(Schema.Json);
const decodeNote = Schema.decodeUnknownOption(Note);
const decodeMeta = Schema.decodeUnknownOption(Meta);
const decodeOptions = Schema.decodeUnknownOption(AgentOptions);

/** Null when the schema can be used. */
const schemaProblem = (schema: Schema.JsonObject) => {
  try {
    compile(schema);

    return null;
  } catch (cause) {
    return `its schema cannot be used: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
};

const readOptions = (given: Schema.Json): AgentOptions | string => {
  const options = Option.getOrNull(decodeOptions(given ?? {}));

  if (options === null)
    return "agent() takes the options label, phase, schema (JSON Schema), model, effort (off, low, medium, high, xhigh, max) and change (true or false).";

  if (options.schema === undefined) return options;

  // A thread with a change reports in words, as every thread does.
  if (options.change === true)
    return "An agent with change: true reports in words. Leave out schema.";

  return schemaProblem(options.schema) ?? options;
};

/** Why a result does not fit the schema that the program gave, or null. */
export const resultProblem = (schema: Schema.JsonObject, value: Schema.Json) => {
  const checked = compile(schema);

  return checked.check(value)
    ? null
    : checked
        .errors(value)
        .slice(0, 5)
        .map(({ message, path }) => `${path === "" ? "the result" : path}: ${message}`)
        .join("; ");
};

/** The random numbers of a run are the same in each replay. */
const seedOf = (id: string) => {
  let seed = 7;

  for (let index = 0; index < id.length; index += 1)
    seed = (Math.imul(seed, 31) + id.charCodeAt(index)) >>> 0;

  return seed;
};

export interface Program {
  /** The random numbers come from it. */
  readonly seed: string;
  readonly script: string;
  /** JSON; empty: none. */
  readonly args: string;
  readonly startedAt: number;
  /** The agents that ended, in that order. */
  readonly settled: ReadonlyArray<Settled>;
}

/** Run the program up to where it waits for an agent that has not ended, or to its end. */
export const play = async (sandbox: CodemodeSandboxBase, program: Program): Promise<Played> => {
  const stop = new AbortController();
  const asked: Array<Asked> = [];
  const log: Array<string> = [];
  const phases: Array<string> = [];
  let meta: typeof Meta.Type | null = null;
  let phase: string | null = null;
  let waits = false;
  let broken: string | null = null;

  const enter = (title: string) => {
    if (!phases.includes(title)) phases.push(title);
  };

  const note = (given: typeof Note.Type | null) => {
    if (given === null) return;

    const { kind, value } = given;

    if (kind === "log") log.push(String(value).slice(0, LINE_LIMIT));
    else if (kind === "phase") {
      phase = String(value).slice(0, LINE_LIMIT);
      enter(phase);
    } else if (kind === "meta") {
      meta = Option.getOrNull(decodeMeta(value));

      if (meta === null || !isName(meta.name)) {
        broken =
          "`meta` needs a name of letters, numbers, - and _ with no spaces, and its values must be plain text.";
        stop.abort();
      } else
        for (const item of meta.phases ?? []) enter(Predicate.isString(item) ? item : item.title);
    }
  };

  const run = sandbox.start(
    `${prelude(program.args)} ${program.script.replace(META, "$1const meta = globalThis.farstepMeta =")}`,
    {
      startedAt: program.startedAt,
      seed: seedOf(program.seed),
      signal: stop.signal,
      timeoutMs: TIMEOUT_MS,
      globals: [{ name: "farstepNote" }, { name: "farstepAgent" }],
      onCall: ({ args, id, name }) => {
        // Nobody waits for the answer to a note, so it gets none.
        if (name === "farstepNote") return note(Option.getOrNull(decodeNote(args)));

        const call = Option.getOrNull(decodeCall(args));

        if (call !== null)
          asked.push({
            id,
            prompt: call.prompt,
            phase: call.phase,
            options: readOptions(call.options),
          });
      },
      onIdle: (seq) => {
        const next = program.settled[seq];

        if (next === undefined) {
          waits = true;
          stop.abort();

          return;
        }

        try {
          run.deliver(
            seq + 1,
            next.at,
            next.id,
            next.outcome.ok ? { ok: true, value: next.outcome.value } : next.outcome,
          );
        } catch {
          broken = "The program did not do the same as before, so it cannot go on.";
          stop.abort();
        }
      },
    },
  );

  const result = await run.result;

  // SAFETY: only the callbacks set `meta`, which TypeScript does not see.
  const known = meta as typeof Meta.Type | null;
  // SAFETY: only the callbacks set `broken`, which TypeScript does not see.
  const wrong = broken as string | null;

  const end = (): End => {
    if (wrong !== null) return End.Failed({ message: wrong });

    if (result.ok) return End.Returned({ value: Option.getOrUndefined(decodeJson(result.value)) });

    if (waits) return End.Waits();

    const { kind, message } = result.error;

    return kind === "sandbox" ? End.Lost({ message }) : End.Failed({ message });
  };

  return {
    name: known?.name ?? "",
    description: known?.description ?? "",
    phases,
    phase,
    log: log.slice(-LOG_KEPT),
    asked,
    end: end(),
  };
};

/** The name and the description of a program that is not run, for a list. */
export const headOf = (script: string) => {
  const head = script.slice(0, 2000);

  const value = (key: string) =>
    new RegExp(`\\b${key}\\s*:\\s*(["'\`])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`).exec(head)?.[2] ?? "";

  return { name: value("name"), description: value("description") };
};

/** How agents write one. In the description of the tool that starts it. */
export const PROGRAM_GUIDE = `The program is plain JavaScript with top-level await and return. It has no network, files or imports: the agents do the work, and it only decides who does what next. Example:
export const meta = { name: 'audit-routes', description: 'Find route handlers with no auth check', phases: ['Find', 'Check'] }
phase('Find')
const found = await agent('List every file under src/routes.', { schema: { type: 'object', required: ['files'], properties: { files: { type: 'array', items: { type: 'string' } } } } })
phase('Check')
const checked = await pipeline(found?.files ?? [], (file) => agent('Look for handlers with no auth check in ' + file, { label: file }))
return checked.filter(Boolean)
- meta comes first. It has a name with no spaces and a description. phases is optional.
- agent(prompt, { label, phase, schema, model, effort, change }) starts one agent and gives its answer: text, or JSON that fits schema (JSON Schema). null: it failed. It has not seen this chat, so the prompt has all that it needs. It has the project's code at the default branch, a shell and the web, and it changes nothing. With change: true it is a normal thread with its own branch, and its answer is its report with the link of its change. Leave out model unless the owner named one.
- parallel([() => agent(...), ...]) runs them together and waits for all. pipeline(items, step, step) takes each item through the steps with no wait for the others; a step gets (value, item, index). Both give null for a part that failed.
- phase(title) names the step that follows, log(text) tells people something, and args is the input.
- Time and random numbers are the same each time that the program runs again after a stop.`;
