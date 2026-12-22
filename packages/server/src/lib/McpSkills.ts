import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Yaml from "effect/encoding/Yaml";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * Skills that an MCP server offers (the `io.modelcontextprotocol/skills` extension): the
 * entries of `skills/list`, and the checks before a file of one reaches the model.
 *
 * The agent sees them as one tool per server, `load_skill`. The owner approves each skill
 * once per chat; the approval holds for the exact files that the entry lists.
 */

const Json = Schema.JsonObject;

export const SkillFile = Schema.Struct({
  uri: Schema.String,
  digest: Schema.String,
  size: Schema.Number,
});

export const Skill = Schema.Struct({
  uri: Schema.String,
  frontmatter: Json,
  resources: Schema.Union([Schema.Array(SkillFile), Schema.Literal("dynamic")]),
});

export type Skill = typeof Skill.Type;

/** The name of the tool that loads a skill or reads one of its files. */
export const TOOL = "load_skill";

const MAX_FILES = 512;
const MAX_BYTES = 16 * 1024 * 1024;

const field = (skill: Skill, key: string) => {
  const value = skill.frontmatter[key];

  return Predicate.isString(value) ? value : "";
};

export const nameOf = (skill: Skill) => field(skill, "name");

/** The skill's folder, with the slash at its end. */
export const rootOf = (skill: Skill) => skill.uri.replace(/SKILL\.md$/, "");

/** Why this skill can't be used, or null when it can. */
export const problemOf = (skill: Skill): string | null => {
  if (!skill.uri.endsWith("/SKILL.md")) return "its address is not a SKILL.md file";

  if (rootOf(skill).split("/").at(-2) !== nameOf(skill))
    return "its name does not match its folder";

  if (skill.resources === "dynamic")
    return "its content changes on each read, so an approval can't be tied to it";

  if (skill.resources.length > MAX_FILES) return `it has more than ${MAX_FILES} files`;

  if (skill.resources.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES)
    return "it is larger than 16 MiB";

  if (!skill.resources.some((file) => file.uri === skill.uri))
    return "its file list has no SKILL.md";

  if (skill.resources.some((file) => !file.uri.startsWith(rootOf(skill))))
    return "its file list names a file outside its folder";

  return null;
};

/** What an approval is for: the exact set of files, by address and digest. */
export const contentKey = (skill: Skill) =>
  skill.resources === "dynamic"
    ? "dynamic"
    : skill.resources
        .map((file) => `${file.uri} ${file.digest}`)
        .toSorted()
        .join("\n");

/** The tool's description: which skills there are, for the model to choose from. */
export const describe = (skills: ReadonlyArray<Skill>) =>
  [
    "Load a skill (instructions for a kind of task) that this server offers, or read a file of a loaded one. Give the skill's address, or the file's.",
    ...skills
      .slice(0, 50)
      .map(
        (skill) =>
          `- ${nameOf(skill)} (${skill.uri}): ${field(skill, "description").slice(0, 300)}`,
      ),
  ].join("\n");

const bytesOf = (content: { readonly text?: string; readonly blob?: string }) =>
  content.text === undefined
    ? Result.getOrElse(Base64.decode(content.blob ?? ""), () => new Uint8Array())
    : new TextEncoder().encode(content.text);

/** Whether a file is the one that the entry lists. */
export const verified = (
  file: typeof SkillFile.Type,
  content: { readonly text?: string; readonly blob?: string },
) =>
  Effect.gen(function* () {
    const bytes = new Uint8Array(bytesOf(content));

    if (bytes.length !== file.size) return false;

    const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes));

    return `sha256:${Hex.encode(new Uint8Array(digest))}` === file.digest;
  });

/** JSON with sorted keys, to compare two objects by content. */
const canonical = (value: Schema.Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;

  const object = Schema.decodeUnknownOption(Json)(value);

  if (Option.isNone(object)) return JSON.stringify(value);

  return `{${Object.entries(object.value)
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
    .join(",")}}`;
};

/** Whether a SKILL.md opens with the frontmatter that the entry shows. */
export const sameFrontmatter = (skill: Skill, text: string) => {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];

  if (block === undefined) return false;

  const parsed = Yaml.parse(block);

  if (Result.isFailure(parsed)) return false;

  const own = Schema.decodeUnknownOption(Json)(parsed.success);

  return Option.isSome(own) && canonical(own.value) === canonical(skill.frontmatter);
};
