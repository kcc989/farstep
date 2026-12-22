import { describe, expect, it } from "vitest";
import { readUse } from "./Box.ts";

describe("readUse", () => {
  it("sees a quiet workspace whose files are all saved", () => {
    expect(readUse("0.02\nsaved\n")).toEqual({ busy: false, saved: true });
  });

  it("sees a command that still runs, and files newer than the save", () => {
    expect(readUse("0.84\nchanged\n")).toEqual({ busy: true, saved: false });
  });

  it("saves again when it cannot read the workspace", () => {
    expect(readUse("")).toEqual({ busy: false, saved: false });
  });
});
