import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromNative, fromRoute } from "./live.ts";
import { ofComparison, ofReport } from "./markdown.ts";
import {
  type Attempt,
  compare,
  FORMAT,
  type Metrics,
  NOT_MEASURED,
  parse,
  type Report,
  summaryOf,
  Unusable,
} from "./report.ts";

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

const FAILED = { status: "failed", checks: [{ name: "works", ok: false }] } as const;

const SKIPPED = { status: "skipped", reason: "No detector.", checks: [] } as const;

const paid = (costUsd: number, more: Partial<Metrics> = {}): Partial<Attempt> => ({
  metrics: { ...NOT_MEASURED, costUsd, ...more },
  costKind: "actual",
});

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

const took = (durationMs: number | null, repeat: number) =>
  attempt({ repeat, metrics: { ...NOT_MEASURED, durationMs } });

const two = (first: boolean, second: boolean) =>
  attempt({
    status: first && second ? "passed" : "failed",
    checks: [
      { name: "one", ok: first },
      { name: "two", ok: second },
    ],
  });

describe("the numbers of a case", () => {
  it("counts what failed attempts cost in the cost of a success", () => {
    const all = [
      attempt(paid(1)),
      attempt({ ...FAILED, ...paid(2), repeat: 2 }),
      attempt({ ...paid(3), repeat: 3 }),
      attempt({ ...SKIPPED, repeat: 4 }),
    ];

    expect(summaryOf(all)).toMatchObject({ passed: 2, of: 3, costPerSuccess: 3 });
  });

  it("has no cost per success with no success, or with a cost that is missing", () => {
    expect(summaryOf([attempt({ ...FAILED, ...paid(2) })]).costPerSuccess).toBeNull();
    expect(summaryOf([attempt(paid(1)), attempt({ repeat: 2 })]).costPerSuccess).toBeNull();
    // Free is known, and is not the same as unknown.
    expect(summaryOf([attempt(paid(0))]).costPerSuccess).toBe(0);
  });

  it("gives a median only when each attempt was measured", () => {
    expect(summaryOf([took(1, 1), took(9, 2), took(3, 3)]).durationMs).toBe(3);
    expect(summaryOf([took(1, 1), took(3, 2)]).durationMs).toBe(2);
    expect(summaryOf([took(1, 1), took(null, 2)]).durationMs).toBeNull();
  });

  it("keeps cold and warm runs apart", () => {
    const one = report([attempt({ cache: "cold" }), attempt({ cache: "warm" })]);

    expect(compare(one, one).rows.map((row) => row.cache)).toEqual(["cold", "warm"]);
  });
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

  it("shows a known fault, and does not call it a regression", () => {
    const known = attempt({ ...FAILED, known: true, reason: "A known fault." });
    const result = compare(report([known]), later([known]));

    expect(result.regressions).toEqual([]);
    expect(result.rows[0]?.result).toBe("known fault");
    expect(ofComparison(result)).toContain("A known fault.");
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

  it("finds a scorer that does not see a bad trace any more", () => {
    const control = { case: "a", trace: "bad", catches: "works" };
    const before = report([attempt()], { controls: [{ ...control, caught: true }] });
    const after = later([attempt()], { controls: [{ ...control, caught: false }] });

    expect(compare(before, after).regressions).toHaveLength(1);
  });

  it.each<[string, Report]>([
    ["other cases or checks", later([attempt({ suite: "s2" })], { suite: "s2" })],
    ["another harness", later([attempt()], { harness: "small machine" })],
    ["simulated and live", later([attempt()], { kind: "simulated" })],
    ["another model", later([attempt({ model: "n" })])],
    ["a repeat more", later([attempt(), attempt({ repeat: 2 })])],
    ["an old result in the report", report([attempt()], { revision: "r2" })],
    ["another kind of cost", later([attempt({ ...paid(1), costKind: "subscription-estimate" })])],
  ])("refuses %s", (_what, after) => {
    expect(() => compare(report([attempt(paid(1))]), after)).toThrow(Unusable);
  });
});

describe("a saved report", () => {
  it("comes back as it was", () => {
    const one = report([attempt(paid(1))]);

    expect(parse(JSON.stringify(one))).toEqual(one);
  });

  it.each<[string, string]>([
    ["text that is no JSON", "{"],
    ["another format", JSON.stringify({ ...report([attempt()]), format: 2 })],
    ["a missing field", JSON.stringify({ ...report([]), attempts: [{ case: "a" }] })],
    [
      "a number that is no measure",
      JSON.stringify(report([attempt({ metrics: { ...NOT_MEASURED, toolCalls: -1 } })])),
    ],
    ["two results of one try", JSON.stringify(report([attempt(), attempt()]))],
    ["a pass with a failed check", JSON.stringify(report([attempt({ checks: FAILED.checks })]))],
    ["a pass with no checks", JSON.stringify(report([attempt({ checks: [] })]))],
    ["a skip with no reason", JSON.stringify(report([attempt({ ...SKIPPED, reason: null })]))],
    ["a cost with no kind", JSON.stringify(report([attempt({ ...paid(1), costKind: null })]))],
  ])("is refused with %s", (_what, text) => {
    expect(() => parse(text)).toThrow(Unusable);
  });
});

const result = (number: number, revision = "r1") => ({
  run: `fixed-bugs-${number}`,
  side: "fixed",
  task: "bugs",
  seconds: [10, 2.5],
  calls: [4, 1],
  checks: [{ name: "works", ok: true, detail: "private words" }],
  revision,
  suite: "s1",
  provider: "api.anthropic.com",
  model: "m",
  startedAt: 100,
});

const saved = (results: ReadonlyArray<ReturnType<typeof result>>) => {
  const folder = mkdtempSync(join(tmpdir(), "native-"));

  for (const one of results) {
    mkdirSync(join(folder, one.run));
    writeFileSync(join(folder, one.run, "result.json"), JSON.stringify(one));
  }

  const call = { run: "fixed-bugs-1", usd: 0.5, input_tokens: 10, output_tokens: 5 };

  writeFileSync(
    join(folder, "usage.jsonl"),
    // The first is from a try before this one, with the same name.
    [
      { ...call, at: 50 },
      { ...call, at: 150 },
      { ...call, at: 160 },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );

  return folder;
};

describe("the results of the live suites", () => {
  it("are reports with numbers and no words of the model", () => {
    const live = fromNative(saved([result(1), result(2)]), "fixed");

    expect(live).toMatchObject({ kind: "live", harness: "native-eval:fixed", revision: "r1" });
    expect(live.attempts).toMatchObject([
      {
        cache: "cold",
        costKind: "actual",
        metrics: { durationMs: 12_500, inputTokens: 20, costUsd: 1, toolCalls: 5 },
      },
      { cache: "warm", costKind: null, metrics: { costUsd: null, inputTokens: null } },
    ]);
    expect(JSON.stringify(live)).not.toContain("private words");
  });

  it("are refused when a folder has old results", () => {
    expect(() => fromNative(saved([result(1), result(2, "r0")]), "fixed")).toThrow(/old ones/);
  });

  it("take the routing eval's verdicts, and none of its replies", () => {
    const file = join(mkdtempSync(join(tmpdir(), "route-")), "eval.json");

    writeFileSync(
      file,
      JSON.stringify({
        backend: "claude",
        model: "sonnet",
        revision: "r1",
        suite: "s1",
        runs: [
          { id: "x", attempt: 0, ms: 5, verdict: { routeOk: true, handoffOk: false }, reply: "hi" },
          { id: "x", attempt: 1, ms: 5, verdict: null, reply: null },
        ],
      }),
    );

    const live = fromRoute(file);

    expect(live.attempts.map((one) => [one.status, one.checks[0]?.ok])).toEqual([
      ["failed", true],
      ["failed", false],
    ]);
    expect(JSON.stringify(live)).not.toContain("hi");
  });
});
