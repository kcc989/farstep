import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { middle } from "./DeployWait.ts";

/**
 * How long the commands and checks of one thread took, so that people see when the same one will
 * end. A command counts as the same only with exactly the same text.
 */

export const Paces = Schema.Record(Schema.String, Schema.Array(Schema.Number));

export type Paces = typeof Paces.Type;

const SAMPLES = 3;
const KEYS = 60;

/** A command is worth a line once it runs this long. */
export const SHOWN_AFTER_MS = 20_000;

export const usual = (paces: Paces, key: string) => middle(paces[key] ?? []);

/** `paces` with one more time, the newest key last. */
export const noted = (paces: Paces, key: string, ms: number): Paces => {
  const { [key]: before = [], ...others } = paces;

  return Object.fromEntries([
    ...Object.entries(others).slice(1 - KEYS),
    [key, [...before, ms].slice(-SAMPLES)],
  ]);
};

const Input = Schema.fromJsonString(
  Schema.Struct({
    command: Schema.optional(Schema.String),
    cmd: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
  }),
);

const decode = Schema.decodeUnknownOption(Input);

/** The words for a call that takes a while, and the key of its times. Null: it says nothing of itself. */
export const callOf = (name: string, input: string) => {
  const found = Option.getOrNull(decode(input));

  if (found === null) return null;

  const command = found.command ?? found.cmd;
  const line = (found.description ?? command ?? "").trim().split("\n")[0]?.trim() ?? "";

  // A long key would fill the storage: the start and the length tell commands apart well enough.
  return line === ""
    ? null
    : {
        title: line.slice(0, 200),
        key: command === undefined ? null : `${name}:${command.length}:${command.slice(0, 300)}`,
      };
};
