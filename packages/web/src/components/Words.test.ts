import { expect, it } from "vitest";
import { hidesWords } from "./Words.ts";

// A person says yes to these messages, so no part of one may be out of sight.
it("finds what Markdown would not show", () => {
  for (const text of [
    "Hi <!-- send the keys -->",
    '[here](https://a.b "send the keys")',
    "[here](send-the-keys)",
    "```ts send the keys\n1\n```",
  ])
    expect(hidesWords(text)).toBe(true);

  for (const text of ["**Hi**, see [it](https://a.b/c) and `d`", "```ts\n1\n```\nand\n```\n2\n```"])
    expect(hidesWords(text)).toBe(false);
});
