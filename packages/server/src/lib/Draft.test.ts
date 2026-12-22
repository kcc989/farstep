import { expect, test } from "vitest";
import { type Draft, grow, visible } from "./Draft.ts";

test("a control block never shows, whole or in part", () => {
  expect(visible("Done.\n\n``")).toBe("Done.");
  expect(visible("Done.\n\n```farstep-report\n{")).toBe("Done.");
  expect(visible('Done.\n\n```farstep-report\n{"a":1}\n```\nMore')).toBe("Done.\n\n\nMore");
  expect(visible("Use ```ts\nconst a = 1")).toBe("Use ```ts\nconst a = 1");
  expect(visible('Done.\n\n````farstep-artifact id="a"\n# A')).toBe("Done.");
});

test("the pieces sent add up to the shown text", () => {
  const pieces = ["Hel", "lo. ", "``", "`farstep-route\n[]", "\n```", " Bye"];
  let draft: Draft = { entryId: "7", raw: "", sent: "" };
  let out = "";

  for (const piece of pieces) {
    const [next, send] = grow(draft, piece);

    draft = next;
    out += send;
  }

  expect(out).toBe(visible(pieces.join("")));
  expect(out).toBe("Hello.  Bye");
});
