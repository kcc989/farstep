import { expect, test } from "vitest";
import { clipMarkdown, steadyMarkdown } from "./LiveText.ts";

test("a marker that is half written does not show", () => {
  const shown = [
    ["a **bol", "a **bol**"],
    ["a **", "a"],
    ["a **bold** and *it", "a **bold** and *it*"],
    ["run `bun te", "run `bun te`"],
    ["see [the docs](https://exa", "see the docs"],
    ["see [the docs](https://example.com)", "see [the docs](https://example.com)"],
    ["Steps:\n-", "Steps:"],
    ["Steps:\n- one\n- **tw", "Steps:\n- one\n- **tw**"],
    ["- *\n- **tw", "- *\n- **tw**"],
    ["1. one\n2.", "1. one"],
    ["Text\n\n| a | b |\n|---|", "Text"],
    ["2 * 3 and snake_case", "2 * 3 and snake_case"],
    ["```ts\nconst a = **b", "```ts\nconst a = **b"],
    ["```ts\na\n``", "```ts\na"],
  ];

  expect(shown.map(([text = ""]) => steadyMarkdown(text))).toEqual(shown.map(([, want]) => want));
});

test("a clipped answer ends at a word and leaves no marker open", () => {
  const clipped = [
    ["Fixed `lib/Fences.ts` today", 40, "Fixed `lib/Fences.ts` today"],
    ["Fixed `lib/Fences.ts` today", 12, "Fixed…"],
    ["Run `bun run test` first", 12, "Run `bun run`…"],
    ["This is **very important** news", 17, "This is **very**…"],
    ["abcdefghij", 4, "abcd…"],
    ["```ts\na\n```\nand more", 14, "```ts\na\n```\n\n…"],
  ] as const;

  expect(clipped.map(([text, max]) => clipMarkdown(text, max))).toEqual(
    clipped.map(([, , want]) => want),
  );
});
