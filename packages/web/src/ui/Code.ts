/**
 * Colors for code: a small scanner that marks comments, strings, numbers and keywords. It
 * knows no grammar, so it never fails on half-written code, and one rule set fits most
 * languages. Each piece keeps its text, so the pieces joined are the code again.
 */

export interface CodePiece {
  readonly kind: "plain" | "comment" | "string" | "number" | "keyword";
  readonly text: string;
}

const KEYWORDS = new Set(
  (
    "abstract and as assert async await begin bool boolean break case catch char class const " +
    "constructor continue crate def default defer del delete do done dyn echo elif else elsif end " +
    "enum esac except export extends extern false fi final finally float fn for foreach from func " +
    "function global go goto if impl implements import in include init instanceof int interface " +
    "is lambda let local long loop match mod module move mut namespace new next nil None not null " +
    "object of or override package pass private protected pub public raise readonly ref require " +
    "return select self Self short static string struct super switch then this throw throws trait " +
    "True true False try type typeof undefined unless unsafe until use using val var virtual void " +
    "when where while with yield"
  ).split(" "),
);

const SQL =
  "add all alter and as asc begin between by case commit create cross default delete desc distinct " +
  "drop else end exists false foreign from full group having if in index inner insert into is join " +
  "key left like limit not null offset on or order outer primary references returning right select " +
  "set table then true union unique update using values view when where with";

const SQL_KEYWORDS = new Set(SQL.split(" "));

/** `#` starts a comment in these; in others it is a color, a heading or a private field. */
const HASH = new Set(
  (
    "bash dockerfile elixir ex exs fish makefile nix perl pl properties py python r rb ruby sh " +
    "shell shellscript toml yaml yml zsh ini conf graphql"
  ).split(" "),
);

const DASH = new Set("hs haskell lua sql psql postgres postgresql mysql sqlite elm".split(" "));

const SQL_NAMES = new Set("sql psql postgres postgresql mysql sqlite".split(" "));

const MARKUP = new Set("html xml svg vue svelte astro".split(" "));

/** These are text, not code. */
const PLAIN = new Set("text txt plain plaintext md markdown mdx console output log csv".split(" "));

const STRING = String.raw`"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|${"`"}(?:\\.|[^${"`"}\\])*${"`"}?`;

/** A Rust lifetime or an apostrophe is not the start of a string. */
const APOSTROPHE = String.raw`'[a-z_]\w*(?!['\w])`;

const REST = String.raw`(?<number>\b\d[\w.]*)|(?<word>[A-Za-z_$][\w$]*)`;

const commentOf = (language: string) => {
  if (MARKUP.has(language)) return String.raw`<!--[\s\S]*?(?:-->|$)|/\*[\s\S]*?(?:\*/|$)`;

  if (HASH.has(language)) return String.raw`(?<![\w$&{])#.*`;

  if (DASH.has(language)) return String.raw`--.*|/\*[\s\S]*?(?:\*/|$)`;

  // CSS has no line comments, and its URLs have two slashes.
  if (language === "css") return String.raw`/\*[\s\S]*?(?:\*/|$)`;

  return String.raw`(?<!:)//.*|/\*[\s\S]*?(?:\*/|$)`;
};

const scanners = new Map<string, RegExp>();

const scannerFor = (language: string) => {
  const known = scanners.get(language);

  if (known !== undefined) return known;

  const quote = language === "rust" || language === "rs" ? `(?<life>${APOSTROPHE})|` : "";

  const made = new RegExp(
    `(?<comment>${commentOf(language)})|${quote}(?<string>${STRING})|${REST}`,
    "g",
  );

  scanners.set(language, made);

  return made;
};

const kindOf = (
  groups: Readonly<Record<string, string | undefined>>,
  language: string,
): CodePiece["kind"] => {
  if (groups["comment"] !== undefined) return "comment";

  if (groups["string"] !== undefined) return "string";

  if (groups["number"] !== undefined) return "number";

  const word = groups["word"];

  if (word === undefined) return "plain";

  const known = SQL_NAMES.has(language) ? SQL_KEYWORDS.has(word.toLowerCase()) : KEYWORDS.has(word);

  return known ? "keyword" : "plain";
};

/** Whether a file or a block is text to read, not code: its long lines wrap. */
export const isPlain = (language: string | null) => {
  const name = (language ?? "").toLowerCase();

  return name === "" || PLAIN.has(name);
};

/** `code` in pieces to color. A language that is not named, or is only text, stays one piece. */
export const codePieces = (code: string, language: string | null): ReadonlyArray<CodePiece> => {
  if (isPlain(language)) return [{ kind: "plain", text: code }];

  const name = (language ?? "").toLowerCase();

  const pieces: Array<CodePiece> = [];
  let plain = "";
  let at = 0;

  for (const match of code.matchAll(scannerFor(name))) {
    const kind = kindOf(match.groups ?? {}, name);

    plain += code.slice(at, match.index);
    at = match.index + match[0].length;

    if (kind === "plain") {
      plain += match[0];
      continue;
    }

    if (plain !== "") pieces.push({ kind: "plain", text: plain });

    plain = "";
    pieces.push({ kind, text: match[0] });
  }

  plain += code.slice(at);

  if (plain !== "") pieces.push({ kind: "plain", text: plain });

  return pieces;
};

/** The language of a file, from its name: the scanner reads extensions as names. */
export const languageOfPath = (path: string): string | null => {
  const file = path.slice(path.lastIndexOf("/") + 1).toLowerCase();

  if (file === "dockerfile" || file === "makefile") return file;

  const dot = file.lastIndexOf(".");

  return dot <= 0 ? null : file.slice(dot + 1);
};
