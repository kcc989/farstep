import { type Command, EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { documentMarkdown, findPassages, parseDocument } from "../client/DocumentText.ts";
import { BLOCKS, HEADINGS, LISTS, MARKS, setLink, TABLES, type Tool } from "./DocumentCommands.ts";

/** The Markdown after commands that run with `find` selected. */
const after = (markdown: string, find: string, ...commands: ReadonlyArray<Command>) => {
  const parsed = parseDocument(markdown);
  const place = findPassages(parsed.doc, [{ quote: find, nth: 0 }])[0];

  if (!place) throw new Error(`no ${find}`);

  let state = EditorState.create({ doc: parsed.doc });

  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, place.from, place.to)));

  for (const command of commands)
    command(state, (tr) => {
      state = state.apply(tr);
    });

  return documentMarkdown(state.doc, parsed).trimEnd();
};

const tool = (name: string): Command => {
  const found = [...HEADINGS, ...MARKS, ...LISTS, ...BLOCKS, ...TABLES].find(
    (item: Tool) => item.name === name,
  );

  if (!found) throw new Error(`no ${name}`);

  return found.run;
};

const table = "| a | b |\n| --- | --: |\n| c | d |";

describe("the tools of a document", () => {
  it.each([
    ["Heading 1", "One", "One", "# One"],
    ["Heading 2", "## One", "One", "One"],
    ["Heading 3", "## One", "One", "### One"],
    ["Strikethrough", "One two", "two", "One ~~two~~"],
    ["Bullet list", "One", "One", "- One"],
    ["Bullet list", "- One", "One", "One"],
    ["Bullet list", "- [x] One", "One", "- One"],
    ["Numbered list", "- One\n- Two", "One", "1. One\n2. Two"],
    ["Task list", "One", "One", "- [ ] One"],
    ["Task list", "- One\n- Two", "One Two", "- [ ] One\n- [ ] Two"],
    ["Task list", "- [x] One", "One", "- One"],
    ["Quote", "One", "One", "> One"],
    ["Quote", "> One", "One", "One"],
    ["Code block", "One", "One", "```\nOne\n```"],
    ["Add a row", table, "a", "| a | b |\n| --- | --: |\n|  |  |\n| c | d |"],
    ["Add a column", table, "c", "| a |  | b |\n| --- | --- | --: |\n| c |  | d |"],
    ["Delete the row", table, "c", "| a | b |\n| --- | --: |"],
    ["Delete the row", table, "a", table],
    ["Delete the column", table, "c", "| b |\n| --: |\n| d |"],
    ["Delete the table", `One\n\n${table}`, "c", "One"],
  ])("%s", (name, markdown, find, expected) => {
    expect(after(markdown, find, tool(name))).toBe(expected);
  });

  it("puts a link on the text, changes it and takes it away", () => {
    expect(after("See the plan", "plan", setLink("farstep.dev"))).toBe(
      "See the [plan](https://farstep.dev)",
    );
    expect(after("See the [plan](https://a.b)", "plan", setLink(""))).toBe("See the plan");
  });

  it("adds a table after the paragraph of the cursor", () => {
    expect(after("One\n\nTwo", "One", tool("Table"))).toBe(
      "One\n\n|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n\nTwo",
    );
  });
});
