/** Reports and comparisons as a short Markdown page. */
import { type Attempt, type Comparison, type Report, summaryOf } from "./report.ts";

const UNKNOWN = "unavailable";

const count = (value: number | null) =>
  value === null ? UNKNOWN : Math.round(value).toLocaleString("en-US");

const seconds = (value: number | null) =>
  value === null ? UNKNOWN : `${(value / 1000).toFixed(1)} s`;

const KIND = { actual: "actual", "subscription-estimate": "estimate" };

const money = (value: number | null, kind: Attempt["costKind"]) =>
  value === null || kind === null ? UNKNOWN : `$${value.toFixed(4)} ${KIND[kind]}`;

const cellsOf = (one: ReturnType<typeof summaryOf>) => [
  one.of === 0 ? "skipped" : `${one.passed}/${one.of}`,
  ...(one.of === 0
    ? ["", "", "", "", ""]
    : [
        seconds(one.durationMs),
        `${count(one.tokensIn)} / ${count(one.tokensOut)}`,
        count(one.toolCalls),
        money(one.costPerSuccess, one.costKind),
        count(one.interventions),
      ]),
];

const HEAD = [
  "Case",
  "Provider, model",
  "Cache",
  "Passed",
  "Median time",
  "Tokens in / out",
  "Tool calls",
  "Cost per success",
  "Stops for a person",
];

const table = (head: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  [head, head.map(() => "---"), ...rows]
    .map((row) => `| ${row.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`)
    .join("\n");

/** What the numbers are, which a reader must know before the table. */
const noteOf = ({ kind }: Report) =>
  kind === "simulated"
    ? "**Simulated.** Scripted events went through Farstep's code. No model ran, so times, tokens and costs are those of the script and say nothing of a real agent."
    : "**Live.** Real models ran. Times and costs vary from run to run.";

const COSTS =
  "`estimate`: what a subscription's tokens cost with an API key; nobody paid it. `actual`: spent on an API key.";

const list = (title: string, lines: ReadonlyArray<string>) =>
  lines.length === 0 ? [] : [`### ${title}\n\n${lines.map((line) => `- ${line}`).join("\n")}`];

/** The same line once, also when several attempts gave it. */
const once = (lines: ReadonlyArray<string>) => [...new Set(lines)];

const place = (one: Pick<Attempt, "case" | "provider">) => `\`${one.case}\` (${one.provider})`;

const failuresOf = (report: Report, known: boolean) =>
  once(
    report.attempts.flatMap((one) =>
      one.status !== "failed" || one.known !== known
        ? []
        : [
            `${place(one)}: ${one.checks.flatMap(({ name, ok }) => (ok ? [] : [name])).join("; ")}${one.reason === null ? "" : `. ${one.reason}`}`,
          ],
    ),
  );

const skippedOf = (report: Report) =>
  once(
    report.attempts.flatMap((one) =>
      one.status === "skipped" ? [`${place(one)}: ${one.reason}`] : [],
    ),
  );

const controlsOf = ({ controls }: Report) => {
  const missed = controls.filter((one) => !one.caught);

  return controls.length === 0
    ? []
    : [
        `Bad traces that the scorer caught: ${controls.length - missed.length} of ${controls.length}.`,
        ...list(
          "Bad traces that the scorer missed",
          missed.map((one) => `\`${one.case}\`: ${one.trace} (${one.catches})`),
        ),
      ];
};

export const ofReport = (report: Report) => {
  const rows = Map.groupBy(report.attempts, (one) =>
    JSON.stringify([one.case, `${one.provider}, ${one.model}`, one.cache]),
  );

  return `${[
    `## ${report.harness} at ${report.revision}`,
    noteOf(report),
    table(
      HEAD,
      [...rows.values()].flatMap((attempts) => {
        const [first] = attempts;

        return first === undefined
          ? []
          : [
              [
                first.case,
                `${first.provider}, ${first.model}`,
                first.cache,
                ...cellsOf(summaryOf(attempts)),
              ],
            ];
      }),
    ),
    COSTS,
    ...list("Failures", failuresOf(report, false)),
    ...list("Known faults of this revision", failuresOf(report, true)),
    ...list("Skipped", skippedOf(report)),
    ...controlsOf(report),
  ].join("\n\n")}\n`;
};

export const ofComparison = ({ before, after, rows, regressions }: Comparison) =>
  `${[
    `## ${after.harness}: ${before.revision} → ${after.revision}`,
    noteOf(after),
    ...(before.revision === after.revision ? ["Both reports are of the same revision."] : []),
    regressions.length === 0 ? "No regression." : `**${regressions.length} regressions.**`,
    table(
      [...HEAD, "Result"],
      rows.map((row) => {
        const now = cellsOf(row.after);

        return [
          row.case,
          `${row.provider}, ${row.model}`,
          row.cache,
          ...cellsOf(row.before).map((cell, index) =>
            cell === now[index] ? cell : `${cell === "" ? "-" : cell} → ${now[index] || "-"}`,
          ),
          row.result,
        ];
      }),
    ),
    COSTS,
    ...list("Regressions", regressions),
    ...list("Other failures", failuresOf(after, false)),
    ...list("Known faults that stay", failuresOf(after, true)),
    ...list("Skipped", skippedOf(after)),
    ...controlsOf(after),
  ].join("\n\n")}\n`;
