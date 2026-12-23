import { describe, expect, it } from "vitest";
import { reportOf } from "./Report.ts";

describe("reportOf", () => {
  it("does not take a turn with no report as done", () => {
    expect(reportOf(null, "I looked at the code.")).toMatchObject({
      outcome: "blocked",
      missing: true,
      summary: "I looked at the code.",
    });
    expect(reportOf(null, 'Done.\n```farstep-report\n{"outcome": \n```').missing).toBe(true);
  });

  it("reads the block of an agent that has the older prompt", () => {
    const report = reportOf(
      null,
      'Fixed.\n```farstep-report\n{"outcome": "done", "testsPassed": 4}\n```',
    );

    expect(report).toMatchObject({ outcome: "done", summary: "Fixed.", testsPassed: 4 });
    expect(report.missing).toBeUndefined();
  });

  it("takes the tool call first, and the pull request from the text when the call has no address", () => {
    expect(
      reportOf(
        { outcome: "failed", summary: "The build breaks.", prUrl: "farstep/fix-build" },
        "See https://github.com/acme/app/pull/9.",
      ),
    ).toMatchObject({
      outcome: "failed",
      summary: "The build breaks.",
      prUrl: "https://github.com/acme/app/pull/9",
    });
  });
});
