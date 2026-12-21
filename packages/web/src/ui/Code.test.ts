import { expect, test } from "vitest";
import { codePieces } from "./Code.ts";

const marked = (code: string, language: string | null) =>
  codePieces(code, language).flatMap(({ kind, text }) =>
    kind === "plain" ? [] : [`${kind}:${text}`],
  );

test("code is split in pieces that join to the same code", () => {
  const cases = [
    ['const a = "x // y"; // note', "ts", ["keyword:const", 'string:"x // y"', "comment:// note"]],
    ["fetch('https://a.b') + 12", "js", ["string:'https://a.b'", "number:12"]],
    [
      "# note\nif a: return 'b'",
      "py",
      ["comment:# note", "keyword:if", "keyword:return", "string:'b'"],
    ],
    ["fn a<'x>(b: &'x str) {}", "rust", ["keyword:fn"]],
    ["SELECT a -- all", "sql", ["keyword:SELECT", "comment:-- all"]],
    ['const half = "open', "ts", ["keyword:const", 'string:"open']],
    ["if this then that", null, []],
  ] as const;

  for (const [code, language, want] of cases) {
    expect(marked(code, language)).toEqual(want);
    expect(
      codePieces(code, language)
        .map((piece) => piece.text)
        .join(""),
    ).toBe(code);
  }
});
