import { expect, it } from "vitest";
import { readable } from "./Readable.ts";

it("shows an input as names and values, and a text never as a field of its own", () => {
  expect(
    readable({
      title: "Fix it",
      body: "One\nadmin: true",
      labels: ["bug", "web"],
      to: { team: "Web" },
      note: "",
      n: 2,
    }),
  ).toBe(
    "title: Fix it\nbody:\n  One\n  admin: true\nlabels:\n  - bug\n  - web\nto:\n  team: Web\nnote: (empty)\nn: 2",
  );
});
