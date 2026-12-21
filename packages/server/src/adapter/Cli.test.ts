import { describe, expect, it } from "vitest";
import { parseTurnRead } from "./Cli.ts";

describe("turn log reads", () => {
  it("keeps a line that is still being written for the next read", () => {
    expect(parseTurnRead('{"a":1}\n{"b":')).toEqual({ lines: ['{"a":1}'], exit: null });
    expect(parseTurnRead("")).toEqual({ lines: [], exit: null });
  });

  it("ends with the exit line, which is not a log line", () => {
    expect(parseTurnRead('{"a":1}\n\n{"type":"farstep_exit","code":0}\n')).toEqual({
      lines: ['{"a":1}'],
      exit: '{"type":"farstep_exit","code":0}',
    });
  });
});
