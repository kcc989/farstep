import { describe, expect, it } from "vitest";
import { parseMessageBlocks } from "./Routing.ts";

describe("parseMessageBlocks", () => {
  it("reads several messages in one fence", () => {
    const text = `\`\`\`farstep-message\n{"to": "thr_a", "text": "x"}\n{"to": "thr_b", "text": "y"}\n\`\`\``;

    expect(parseMessageBlocks(text).map((m) => m.to)).toEqual(["thr_a", "thr_b"]);
  });
});
