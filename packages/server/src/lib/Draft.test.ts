import { expect, test } from "vitest";
import { visible } from "./Draft.ts";

test("a control block never shows, whole or in part", () => {
  expect(visible("Done.\n\n``")).toBe("Done.");
  expect(visible("Done.\n\n```farstep-report\n{")).toBe("Done.");
  expect(visible('Done.\n\n```farstep-report\n{"a":1}\n```\nMore')).toBe("Done.\n\n\nMore");
  expect(visible("Use ```ts\nconst a = 1")).toBe("Use ```ts\nconst a = 1");
});
