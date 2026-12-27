import * as Schema from "effect/Schema";
import { frontmatter } from "./Customization.ts";
import {
  CODE_REVIEW,
  MAX_REVIEW_AGENTS,
  type ReviewAgent,
  reviewAgentProblem,
  VERIFIER_ID,
} from "./ReviewAgent.ts";

/**
 * An agent as one Markdown file in a repository: what it does is the text, and how it runs is the
 * front matter. Its result is a check: a change does not merge by itself before the agent has looked
 * at its newest commit and found nothing serious.
 */

/** Read from the default branch only, so a change cannot write or loosen its own check. */
export const AGENT_DIR = ".farstep/agents";

export const MAX_AGENT_FILES = MAX_REVIEW_AGENTS;

/** A longer file is not read. */
export const AGENT_FILE_BYTES = 20_000;

export const MAX_AGENT_MINUTES = 30;

/** What an agent file can give as `model` in place of a model's name. */
export const FILE_MODELS = { project: "project", otherVendor: "another-vendor" } as const;

/** What starts it. One value today; other events come with the agents that are no check. */
const EVENTS: ReadonlyArray<string> = ["change.opened", "change.updated"];

const TOOLS: ReadonlyArray<string> = ["read", "shell"];

/** What an agent gives: faults that it saw in the change, or scenarios that it played with it. */
const RESULTS = { findings: "findings", proof: "proof" } as const;

const ON_FAILURE = { send: "send-to-author", wait: "wait-for-owner" } as const;

const KEYS: ReadonlyArray<string> = [
  "name",
  "description",
  "on",
  "paths",
  "tools",
  "model",
  "minutes",
  "result",
  "on-failure",
];

export type AgentSpec = Pick<
  ReviewAgent,
  | "name"
  | "kind"
  | "instructions"
  | "fix"
  | "paths"
  | "otherVendor"
  | "shell"
  | "minutes"
  | "modelName"
>;

const isProblem = Schema.is(Schema.String);

const HEAD = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** A key with its value, more of the value before it, a comment, or nothing. */
const HEAD_LINE = /^(?:[A-Za-z_][\w-]*:(?:\s.*)?|\s+\S.*|#.*|\s*)$/;

/** `[a, "b"]`, `a, b` or the indented lines `- a`, which `frontmatter` joins to one. */
export const listOf = (value: string) =>
  (value.startsWith("- ")
    ? value.slice(2).split(/ - /)
    : value.replace(/^\[(.*)\]$/, "$1").split(",")
  )
    .map((item) => item.trim().replaceAll(/^["']|["']$/g, ""))
    .filter((item) => item !== "");

/** The keys at the top of a file with their values. A string is what is wrong with them. */
export const fieldsOf = (head: string, keys: ReadonlyArray<string>) => {
  // `frontmatter` passes over a line that it cannot read, and the file would then do something else.
  const odd = head.split(/\r?\n/).find((line) => !HEAD_LINE.test(line));

  if (odd !== undefined) return `This line cannot be read: ${odd.slice(0, 80)}`;

  const fields = new Map(Object.entries(frontmatter(`---\n${head}\n---\n`)));

  // A wrong key must not be passed over: `path` for `paths` would change what a check covers.
  for (const [key, value] of fields) {
    if (!keys.includes(key)) return `"${key}" is not a key. The keys are: ${keys.join(", ")}.`;

    if (value === "") return `"${key}" has no value.`;
  }

  return fields;
};

/** One agent file. A string is what is wrong with it. */
export const parseAgentFile = (path: string, text: string): AgentSpec | string => {
  const head = HEAD.exec(text)?.[1];

  if (head === undefined && text.startsWith("---"))
    return "The front matter has no closing line of ---.";

  const fields = fieldsOf(head ?? "", KEYS);

  if (isProblem(fields)) return fields;

  const on = listOf(fields.get("on") ?? EVENTS.join(","));

  if (on.length !== EVENTS.length || EVENTS.some((event) => !on.includes(event)))
    return `"on" can only be [${EVENTS.join(", ")}] now.`;

  const tools = listOf(fields.get("tools") ?? "read");
  const unknown = tools.find((tool) => !TOOLS.includes(tool));

  if (unknown !== undefined)
    return `"${unknown}" is not a tool. The tools are: ${TOOLS.join(", ")}.`;

  const given = fields.get("minutes");
  const minutes = given === undefined ? undefined : Number(given);

  if (
    minutes !== undefined &&
    !(Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_AGENT_MINUTES)
  )
    return `"minutes" must be a whole number from 1 to ${MAX_AGENT_MINUTES}.`;

  const onFailure = fields.get("on-failure") ?? ON_FAILURE.send;

  if (onFailure !== ON_FAILURE.send && onFailure !== ON_FAILURE.wait)
    return `"on-failure" must be ${ON_FAILURE.send} or ${ON_FAILURE.wait}.`;

  const result = fields.get("result") ?? RESULTS.findings;

  if (result !== RESULTS.findings && result !== RESULTS.proof)
    return `"result" must be ${RESULTS.findings} or ${RESULTS.proof}.`;

  const isForProof = result === RESULTS.proof;

  // It cannot play a scenario without one.
  if (isForProof && fields.has("tools") && !tools.includes("shell"))
    return `An agent with "result: ${RESULTS.proof}" needs the tool shell.`;

  const model = fields.get("model") ?? FILE_MODELS.project;

  const spec: AgentSpec = {
    name: (fields.get("name") ?? path.split("/").at(-1)?.replace(/\.md$/, "") ?? "").trim(),
    instructions: text.replace(HEAD, "").trim(),
    fix: onFailure === ON_FAILURE.send,
    paths: listOf(fields.get("paths") ?? ""),
    ...(isForProof
      ? { kind: "verify" as const }
      : tools.includes("shell")
        ? { shell: true }
        : undefined),
    ...(minutes === undefined ? undefined : { minutes }),
    ...(model === FILE_MODELS.otherVendor
      ? { otherVendor: true }
      : model === FILE_MODELS.project
        ? undefined
        : { modelName: model }),
  };

  return reviewAgentProblem(spec) ?? spec;
};

/** Whether a save only turns an agent on or off, which is all that can be saved of one in a file. */
export const sameButOn = (before: ReviewAgent, after: ReviewAgent) =>
  before.name === after.name &&
  before.instructions === after.instructions &&
  before.fix === after.fix &&
  before.paths.join("\n") === after.paths.join("\n") &&
  after.model === null;

export const inFile = ({ file, repository }: Pick<ReviewAgent, "file" | "repository">) =>
  repository === undefined
    ? `This agent is the file ${file} of an extension. Turn the agent off here, or ask the project chat to remove the extension.`
    : `This agent is the file ${file}. Change that file in a thread, or turn the agent off here.`;

/** What the project chat needs to have a file written. */
export const AGENT_FILE_GUIDE = `An agent can also be a file ${AGENT_DIR}/<name>.md on a repository's default branch. A thread writes it like other code, and it works from the merge on. Only a file can have a shell or a time limit. Its front matter can have, each on one line: ${[
  "name",
  "paths: [web/**]",
  "tools: [read, shell]",
  `model: a model's name, ${FILE_MODELS.project} or ${FILE_MODELS.otherVendor}`,
  `minutes: 1 to ${MAX_AGENT_MINUTES}`,
  `result: ${RESULTS.findings}, or ${RESULTS.proof} for one that plays scenarios with the running app like the Verifier`,
  `on-failure: ${ON_FAILURE.send} or ${ON_FAILURE.wait}`,
].join(
  "; ",
)}. The text under it says what to do. A change waits until each agent has looked at it.`;

/** A short name for a file, for an id. Two files of a project must not get the same one. */
const hashOf = (text: string) => {
  let hash = 0x81_1c_9d_c5;

  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01_00_01_93);

  return (hash >>> 0).toString(36);
};

/** The agent that a file of a repository makes. With `problem`, it runs nothing and holds merges. */
export const agentOfFile = (repository: string, path: string, text: string | null): ReviewAgent => {
  const base = (path.split("/").at(-1) ?? path).replace(/\.md$/, "");

  const spec =
    text === null
      ? `The file is longer than ${AGENT_FILE_BYTES} bytes.`
      : parseAgentFile(path, text);

  const shared = {
    id: `file-${hashOf(`${repository.toLowerCase()}/${path}`)}-${base.replaceAll(/[^\w-]/g, "-").slice(0, 40)}`,
    enabled: true,
    model: null,
    file: path,
    repository,
  };

  return isProblem(spec)
    ? { ...shared, name: base, instructions: "", fix: false, paths: [], problem: spec }
    : { ...shared, ...spec };
};

/** The agents that each project has from the start, in the same words that a file has. */
const PRESET_FILES = {
  [CODE_REVIEW]: `---
name: Code review
---
Find bugs that this change adds: wrong logic, missing error handling where an error can really happen, races, lost data, broken callers of changed code, and work that the task asked for but the change does not do. Report style only when a rule of the repository asks for it.`,

  slop: `---
name: Slop
---
Find code that does not need to be there: copies of a helper that the repository already has, layers with one use, checks for cases that cannot occur, dead code, comments that repeat the code, tests that check nothing, and changes that the task did not ask for. Name the shorter form. Use high severity only for code that will clearly cause harm if it stays.`,

  security: `---
name: Security
---
Find security faults that this change adds and that a real attacker could use: missing access checks, injection, secrets in code or logs, unsafe handling of input from outside, and weak use of cryptography. For each one, say who the attacker is and what they get.`,
};

/** The agent that a file of Farstep's own makes. */
const builtIn = (id: string, text: string, enabled: boolean): ReviewAgent => {
  const { file: _file, repository: _repository, ...agent } = agentOfFile("", `${id}.md`, text);

  return { ...agent, id, enabled };
};

/** All off: a review costs tokens on each change. The owner's edits replace them. */
export const REVIEW_PRESETS: ReadonlyArray<ReviewAgent> = Object.entries(PRESET_FILES).map(
  ([id, text]) => builtIn(id, text, false),
);

/** Every project has this one agent, on at first: it can be edited and turned off, not deleted. */
export const VERIFIER: ReviewAgent = builtIn(
  VERIFIER_ID,
  `---
name: Verifier
result: proof
---
Use the app like a person would, and look at the result on the screen or in the output. For code with no screen, call it the way its users do: a command, a request, or a small program.`,
  true,
);
