import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Typed values in Durable Object storage. Every value goes through its Schema as
 * JSON, so the contract schemas stay the one source of truth for stored data.
 */
/** `end` is exclusive; `reverse` lists the highest keys first. */
export interface ListRange {
  readonly start?: string;
  readonly end?: string;
  readonly limit?: number;
  readonly reverse?: boolean;
  /** Leaves out rows that do not have this string anywhere, and does not decode them. */
  readonly containing?: string;
}

const listOptions = (prefix: string, options?: ListRange) => {
  const out: DurableObjectListOptions = { prefix };

  if (options?.start !== undefined) out.start = options.start;

  if (options?.limit !== undefined) out.limit = options.limit;

  if (options?.end !== undefined) out.end = options.end;

  if (options?.reverse !== undefined) out.reverse = options.reverse;

  return out;
};

export const make = Effect.gen(function* () {
  const state = yield* Cloudflare.DurableObjectState;
  const storage = state.storage;

  const get = <S extends Schema.Codec<unknown, unknown>>(schema: S, key: string) =>
    storage.get<string>(key).pipe(
      Effect.map((raw) =>
        raw === undefined
          ? Option.none<S["Type"]>()
          : Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw),
      ),
      Effect.orDie,
    );

  const put = <S extends Schema.Codec<unknown, unknown>>(
    schema: S,
    key: string,
    value: S["Type"],
  ) =>
    Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
      Effect.flatMap((raw) => storage.put(key, raw)),
      Effect.orDie,
    );

  const list = <S extends Schema.Codec<unknown, unknown>>(
    schema: S,
    prefix: string,
    options?: ListRange,
  ) =>
    storage.list<string>(listOptions(prefix, options)).pipe(
      Effect.map((rows) => {
        const out: Array<readonly [string, S["Type"]]> = [];
        // Once for all rows: to make it takes longer than to decode a row.
        const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));

        const part = options?.containing === undefined ? null : JSON.stringify(options.containing);

        for (const [key, raw] of rows) {
          if (part !== null && !raw.includes(part)) continue;

          const decoded = decode(raw);

          if (Option.isSome(decoded)) out.push([key, decoded.value]);
        }

        return out;
      }),
      Effect.orDie,
    );

  const remove = (key: string) => storage.delete(key).pipe(Effect.orDie, Effect.asVoid);

  return { get, put, list, remove, state };
});
