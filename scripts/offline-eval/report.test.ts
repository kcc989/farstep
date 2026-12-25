import { describe, expect, it } from "vitest";
import { ofReport } from "./markdown.ts";
import { type Attempt, compare, FORMAT, NOT_MEASURED, type Report } from "./report.ts";

const attempt = (patch: Partial<Attempt> = {}): Attempt => ({
  case: "a",
  provider: "p",
  model: "m",
  cache: "warm",
  repeat: 1,
  revision: "r1",
  suite: "s1",
  status: "passed",
  reason: null,
  known: false,
  checks: [{ name: "works", ok: true }],
  metrics: NOT_MEASURED,
  costKind: null,
  ...patch,
});

const SKIPPED = { status: "skipped", reason: "No detector.", checks: [] } as const;

const report = (attempts: ReadonlyArray<Attempt>, patch: Partial<Report> = {}): Report => ({
  format: FORMAT,
  kind: "live",
  harness: "h",
  revision: "r1",
  suite: "s1",
  createdAt: "2026-12-24T00:00:00.000Z",
  attempts,
  controls: [],
  ...patch,
});

const later = (attempts: ReadonlyArray<Attempt>, patch: Partial<Report> = {}) =>
  report(
    attempts.map((one) => ({ ...one, revision: "r2" })),
    { revision: "r2", ...patch },
  );

const two = (first: boolean, second: boolean) =>
  attempt({
    status: first && second ? "passed" : "failed",
    checks: [
      { name: "one", ok: first },
      { name: "two", ok: second },
    ],
  });

describe("a comparison", () => {
  it("finds a case and a single check that got worse", () => {
    expect(compare(report([two(true, true)]), later([two(true, false)])).regressions).toEqual([
      'a | p | m | warm: "two" passed more often before',
    ]);
    // It failed before too, and now fails more.
    expect(compare(report([two(true, false)]), later([two(false, false)])).rows[0]?.result).toBe(
      "worse",
    );
  });

  it("takes a skipped case for a gap, and one that is skipped now for a regression", () => {
    const skipped = attempt(SKIPPED);

    expect(compare(report([skipped]), later([skipped])).rows[0]?.result).toBe("skipped");
    expect(compare(report([skipped]), later([attempt()]))).toMatchObject({
      regressions: [],
      rows: [{ result: "new" }],
    });
    expect(compare(report([attempt()]), later([skipped])).regressions).toHaveLength(1);
    expect(ofReport(report([skipped]))).toContain("No detector.");
  });
});
