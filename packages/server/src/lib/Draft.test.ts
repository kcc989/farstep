import { expect, test } from "vitest";
import { type Draft, grow, making, visible } from "./Draft.ts";

test("a control block never shows, whole or in part", () => {
  expect(visible("Done.\n\n``")).toBe("Done.");
  expect(visible("Done.\n\n```farstep-report\n{")).toBe("Done.");
  expect(visible('Done.\n\n```farstep-report\n{"a":1}\n```\nMore')).toBe("Done.\n\n\nMore");
  expect(visible("Use ```ts\nconst a = 1")).toBe("Use ```ts\nconst a = 1");
});

test("the pieces sent add up to the shown text", () => {
  const pieces = ["Hel", "lo. ", "``", "`farstep-message\n[]", "\n```", " Bye"];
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

test("names the page that is being written, until it is whole", () => {
  const open = 'Here:\n```farstep-artifact id="a" title="Reading list"\n<html>';

  expect(making("Here:")).toBeNull();
  expect(making(open)).toBe("Reading list");
  expect(making(`${open}</html>\n\`\`\``)).toBeNull();
});
