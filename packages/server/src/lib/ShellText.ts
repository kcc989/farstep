import * as Encoding from "effect/encoding/Base64";

/**
 * Long texts in a shell command. Linux takes at most 128 KiB in one argument, and a script for
 * `sh -c` is one argument: a system prompt and a long conversation together pass that, and the
 * command then does not start. Each long text is written once, however often the command uses it,
 * and through files when the script would still be too long.
 */

/** Single-quote a value for `sh`. */
export const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/** The most bytes that one argument gets here: Linux's 131,072, with room for what goes around it. */
export const ARGUMENT_LIMIT = 120_000;

/** The most bytes of long texts that go in the script itself. */
const SCRIPT_LIMIT = 90_000;

/** Base64 characters in one piece of a file. A multiple of 4, so each piece decodes by itself. */
const PIECE = 96_000;

/** Up to this length a text stays where it is used. */
const SHORT = 1_000;

export const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/** The texts of one command. `path` is where their files go in the container. */
export const make = (path: string) => {
  const names = new Map<string, string>();

  /** The text as one word of the command. */
  const word = (text: string) => {
    if (text.length <= SHORT) return quote(text);

    const name = names.get(text) ?? `farstep_text${names.size + 1}`;

    names.set(text, name);

    return `"$${name}"`;
  };

  /** The scripts to run first, one at a time, and what goes in front of the command. */
  const setup = () => {
    const texts = [...names].map(([text, name]) => ({ text, name, file: `${path}.${name}` }));

    if (texts.reduce((sum, { text }) => sum + bytesOf(quote(text)), 0) <= SCRIPT_LIMIT)
      return {
        before: [],
        open: texts.map(({ text, name }) => `${name}=${quote(text)} && `).join(""),
      };

    return {
      before: texts.flatMap(({ text, file }) => {
        const encoded = Encoding.encode(text);
        const pieces = Math.ceil(encoded.length / PIECE);

        return Array.from(
          { length: pieces },
          (_, index) =>
            `printf %s '${encoded.slice(index * PIECE, (index + 1) * PIECE)}' | base64 -d ${index === 0 ? ">" : ">>"} ${quote(file)}`,
        );
      }),
      open: texts
        .map(({ name, file }) => `${name}="$(cat ${quote(file)})" && rm -f ${quote(file)} && `)
        .join(""),
    };
  };

  return { word, setup };
};
