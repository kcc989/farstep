import { expect, it } from "vitest";
import { type Node, breaks } from "./contract-check.ts";

const text = { type: "string" };

const object = (properties: NonNullable<Node["properties"]>, required: ReadonlyArray<string>) => ({
  type: "object",
  properties,
  required,
});

const contract = (params: ReadonlyArray<string>, ...entries: ReadonlyArray<object>) => ({
  methods: [
    {
      name: "List",
      params: params.map((name) => ({ name, schema: text, required: true })),
      result: { schema: { type: "array", items: { anyOf: entries } } },
    },
  ],
  components: { schemas: {} },
});

const kind = (
  name: string,
  properties: NonNullable<Node["properties"]>,
  required: ReadonlyArray<string>,
) => object({ _tag: { type: "string", enum: [name] }, ...properties }, ["_tag", ...required]);

const before = contract(["id"], kind("Note", { text }, ["text"]));

it("lets the contract grow", () => {
  const nullable = { anyOf: [text, { type: "null" }] };

  expect(
    breaks(
      before,
      contract(
        ["id"],
        kind("Note", { text, by: text, at: nullable }, ["text", "at"]),
        kind("Picture", { url: text }, ["url"]),
      ),
    ),
  ).toEqual([]);
});

it("finds what an app or a deployment of another version would miss", () => {
  const found = (after: Parameters<typeof breaks>[1]) => breaks(before, after).join("\n");

  expect(found({ ...before, methods: [] })).toContain("List is gone");
  expect(found(contract(["id", "page"], kind("Note", { text }, ["text"])))).toContain("List(page)");
  expect(found(contract(["id"], kind("Note", { text }, [])))).toContain("List[].text is not");
  expect(found(contract(["id"], kind("Note", { text, by: text }, ["text", "by"])))).toContain(
    "List[].by is always",
  );
});
