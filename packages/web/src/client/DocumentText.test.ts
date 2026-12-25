import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { documentMarkdown, findPassages, parseDocument } from "./DocumentText.ts";
import { EditorState } from "prosemirror-state";

const plan = readFileSync(
  new URL("../../../../scripts/dev-artifacts/sync-plan.md", import.meta.url),
  "utf8",
);

/** The Markdown after one place of the text is replaced, as a person does it in the editor. */
const typed = (markdown: string, find: string, text: string) => {
  const parsed = parseDocument(markdown);
  const place = findPassages(parsed.doc, [{ quote: find, nth: 0 }])[0];

  if (!place) throw new Error(`no ${find}`);

  const state = EditorState.create({ doc: parsed.doc });
  const { doc } = state.apply(state.tr.insertText(text, place.from, place.to));

  return documentMarkdown(doc, parsed);
};

describe("documentMarkdown", () => {
  it.each([
    ["a whole plan", plan],
    ["odd spacing", "\n\nOne\n\n\n\n* a\n* b\n\n\n---\nSetext\n===\n\nlast"],
    ["a table and code together", "| a |\n|---|\n| b |\n```\ncode\n\n```\n"],
    ["nothing", ""],
  ])("gives %s back as it was", (_name, markdown) => {
    const parsed = parseDocument(markdown);

    expect(documentMarkdown(parsed.doc, parsed).trimEnd()).toBe(markdown.trimEnd());
  });

  it("changes only the block that a person edited", () => {
    const changed = typed(plan, "the last edit wins today", "both edits stay");
    const before = plan.split("\n");
    const after = changed.split("\n");

    expect(after.length).toBe(before.length);
    expect(after.filter((line, index) => line !== before[index])).toEqual([
      "When two devices edit one note, both edits stay. That can lose text. See [the notes on merging](https://automerge.org/docs/hello/) for a better way.",
    ]);
  });

  it("keeps the addresses of named links when the text around them changes", () => {
    const markdown = "See [the guide][g].\n\n[g]: https://example.com/guide\n\nMore text.\n";

    expect(typed(markdown, "More text", "Less text")).toContain("[g]: https://example.com/guide");
  });
});

it("reads no HTML and no script links", () => {
  const { doc } = parseDocument('<img src=x onerror="alert(1)"> [go](javascript:alert(1))');

  expect(doc.textContent).toContain("<img");
  expect(JSON.stringify(doc.toJSON())).not.toContain('"link"');
});
