import * as Schema from "effect/Schema";

const isText = Schema.is(Schema.String);

const isList = Schema.is(Schema.Array(Schema.Json));

const isFields = Schema.is(Schema.Record(Schema.String, Schema.Json));

const under = (text: string) =>
  text
    .split("\n")
    .map((line) => `\n  ${line}`)
    .join("");

/**
 * A JSON value as a person reads it: a name and its value on each line. What is in a value stands
 * further in, so a text never looks like a field of its own.
 */
export const readable = (value: Schema.Json): string => {
  if (isText(value)) return value === "" ? "(empty)" : value.replaceAll("\r\n", "\n");

  if (isList(value))
    return value.length === 0
      ? "[]"
      : value.map((item) => `- ${readable(item).replaceAll("\n", "\n  ")}`).join("\n");

  if (!isFields(value)) return String(value);

  const fields = Object.entries(value);

  if (fields.length === 0) return "{}";

  return fields
    .map(([name, item]) => {
      const text = readable(item);
      const nested = (isList(item) || isFields(item)) && Object.keys(item).length > 0;

      return nested || text.includes("\n") ? `${name}:${under(text)}` : `${name}: ${text}`;
    })
    .join("\n");
};
