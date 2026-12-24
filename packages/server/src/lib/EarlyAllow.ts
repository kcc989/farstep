import { type Controls, type ControlsPatch, TOOL_KEYS } from "@farstep/contract/Controls";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Kv from "./Kv.ts";
import { OWN_SERVERS } from "./SafeCalls.ts";

/**
 * The tools that one layer of the controls had on Allow before a person could pick Auto
 * (contract AutoNotice.ts). The list is taken once, before the layer changes for the first time.
 * So an Allow that a person sets later is never questioned. An empty list: nothing left to say.
 */

type Store = Pick<Effect.Success<typeof Kv.make>, "get" | "put">;

const KEY = "early-allow";

const Keys = Schema.Array(Schema.String);

const mcpOf = (key: string) => {
  const [prefix, server = "", ...tool] = key.split("__");

  return prefix === "mcp" ? { server, tool: tool.join("__") } : null;
};

/** Whether auto mode would look at calls of this tool. The others read, or have their own gate. */
const isJudged = (key: string) => {
  const mcp = mcpOf(key);

  return mcp === null ? key === "bash" || key === "edit" : !OWN_SERVERS.has(mcp.server);
};

const allowedIn = ({ rules = {} }: Controls) =>
  Object.keys(rules).filter((key) => rules[key] === "allow" && isJudged(key));

/** The tools to tell the person about: on Allow since before, and not answered yet. */
export const open = (kv: Store, controls: Controls) =>
  Effect.gen(function* () {
    const allowed = allowedIn(controls);
    const saved = yield* kv.get(Keys, KEY);

    if (Option.isNone(saved)) yield* kv.put(Keys, KEY, allowed);

    return allowed.filter((key) => Option.getOrElse(saved, () => allowed).includes(key));
  });

/** The person answered. */
export const close = (kv: Store) => kv.put(Keys, KEY, []);

/** Auto is the default: no rule. */
export const toAuto = (keys: ReadonlyArray<string>): ControlsPatch => ({
  rules: Object.fromEntries(keys.map((key) => [key, null])),
});

const labelOf = (key: string) => {
  const mcp = mcpOf(key);

  if (mcp !== null)
    return mcp.tool === "" ? `All tools of ${mcp.server}` : `${mcp.server}: ${mcp.tool}`;

  return key === "bash" ? TOOL_KEYS.bash : TOOL_KEYS.edit;
};

const NAMED = 3;

/** These tools in words, short enough for a card. */
export const named = (keys: ReadonlyArray<string>): ReadonlyArray<string> => {
  const more = keys.length - NAMED;

  return more > 1 ? [...keys.slice(0, NAMED).map(labelOf), `and ${more} more`] : keys.map(labelOf);
};
