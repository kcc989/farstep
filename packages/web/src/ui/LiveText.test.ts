import { expect, test } from "vitest";
import { steadyMarkdown } from "./LiveText.ts";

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
