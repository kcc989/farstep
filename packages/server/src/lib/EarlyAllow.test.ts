import type { Controls } from "@farstep/contract/Controls";
import { patchControls } from "@farstep/contract/Controls";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as EarlyAllow from "./EarlyAllow.ts";

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // SAFETY: the runtime context is only for the Durable Object's own storage.
  Effect.runPromise(effect as Effect.Effect<A, E>);

const store = () => {
  const rows = new Map<string, string>();

  const kv: Parameters<typeof EarlyAllow.open>[0] = {
    get: (schema, key) =>
      Effect.sync(() =>
        Option.flatMap(Option.fromUndefinedOr(rows.get(key)), (raw) =>
          Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw),
        ),
      ),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => {
          rows.set(key, raw);
        }),
        Effect.orDie,
      ),
  };

  const open = (controls: Controls) => run(EarlyAllow.open(kv, controls));
  const close = () => run(EarlyAllow.close(kv));

  return { open, close };
};

const OLD: Controls = {
  rules: { bash: "allow", mcp__linear: "allow", edit: "ask", read: "allow", mcp__files: "allow" },
};

it("names only the tools on Allow that auto mode would check", async () => {
  expect(EarlyAllow.named(await store().open(OLD))).toEqual([
    "Run shell commands",
    "All tools of linear",
  ]);
});

it("never questions an Allow from after the first look, nor one that was answered", async () => {
  const { open } = store();

  expect(await open({})).toEqual([]);
  expect(await open(OLD)).toEqual([]);

  const old = store();

  expect(await old.open(OLD)).toEqual(["bash", "mcp__linear"]);
  expect(await old.open(patchControls(OLD, EarlyAllow.toAuto(["bash"])))).toEqual(["mcp__linear"]);

  await old.close();

  expect(await old.open(OLD)).toEqual([]);
});
