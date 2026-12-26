import * as Schema from "effect/Schema";
import { frontmatter } from "./Customization.ts";
import {
  CODE_REVIEW,
  MAX_REVIEW_AGENTS,
  type ReviewAgent,
  reviewAgentProblem,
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

const ON_FAILURE = { send: "send-to-author", wait: "wait-for-owner" } as const;

const KEYS: ReadonlyArray<string> = [
  "name",
  "description",
  "on",
  "paths",
  "tools",
  "model",
  "minutes",
  "on-failure",
];

export type AgentSpec = Pick<
  ReviewAgent,
  "name" | "instructions" | "fix" | "paths" | "otherVendor" | "shell" | "minutes" | "modelName"
>;

const HEAD = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** A key with its value, more of the value before it, a comment, or nothing. */
const HEAD_LINE = /^(?:[A-Za-z_][\w-]*:(?:\s.*)?|\s+\S.*|#.*|\s*)$/;

/** `[a, "b"]`, `a, b` or the indented lines `- a`, which `frontmatter` joins to one. */
const listOf = (value: string) =>
  (value.startsWith("- ")
    ? value.slice(2).split(/ - /)
    : value.replace(/^\[(.*)\]$/, "$1").split(",")
  )
    .map((item) => item.trim().replaceAll(/^["']|["']$/g, ""))
    .filter((item) => item !== "");

/** One agent file. A string is what is wrong with it. */
export const parseAgentFile = (path: string, text: string): AgentSpec | string => {
  const head = HEAD.exec(text)?.[1];

  if (head === undefined && text.startsWith("---"))
    return "The front matter has no closing line of ---.";

  // `frontmatter` passes over a line that it cannot read, and the agent would then do something else.
  const odd = head?.split(/\r?\n/).find((line) => !HEAD_LINE.test(line));

  if (odd !== undefined) return `This line cannot be read: ${odd.slice(0, 80)}`;

  const fields = new Map(Object.entries(frontmatter(text)));

  // A wrong key must not be passed over: `path` for `paths` would change what the check covers.
  for (const [key, value] of fields) {
    if (!KEYS.includes(key)) return `"${key}" is not a key. The keys are: ${KEYS.join(", ")}.`;

    if (value === "") return `"${key}" has no value.`;
  }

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

  const model = fields.get("model") ?? FILE_MODELS.project;

  const spec: AgentSpec = {
    name: (fields.get("name") ?? path.split("/").at(-1)?.replace(/\.md$/, "") ?? "").trim(),
    instructions: text.replace(HEAD, "").trim(),
    fix: onFailure === ON_FAILURE.send,
    paths: listOf(fields.get("paths") ?? ""),
    ...(tools.includes("shell") ? { shell: true } : undefined),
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

export const inFile = (file: string) =>
  `This agent is the file ${file}. Change that file in a thread, or turn the agent off here.`;

/** What the project chat needs to have a file written. */
export const AGENT_FILE_GUIDE = `An agent can also be a file ${AGENT_DIR}/<name>.md on a repository's default branch. A thread writes it like other code, and it works from the merge on. Only a file can have a shell or a time limit. Its front matter can have, each on one line: ${[
  "name",
  "paths: [web/**]",
  "tools: [read, shell]",
  `model: a model's name, ${FILE_MODELS.project} or ${FILE_MODELS.otherVendor}`,
  `minutes: 1 to ${MAX_AGENT_MINUTES}`,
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

const isProblem = Schema.is(Schema.String);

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

/** All off: a review costs tokens on each change. The owner's edits replace them. */
export const REVIEW_PRESETS: ReadonlyArray<ReviewAgent> = Object.entries(PRESET_FILES).flatMap(
  ([id, text]) => {
    const spec = parseAgentFile(`${id}.md`, text);

    return isProblem(spec) ? [] : [{ id, ...spec, enabled: false, model: null }];
  },
);
