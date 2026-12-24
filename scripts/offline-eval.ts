#!/usr/bin/env bun
/**
 * Checks agent behaviour with scripted events, and compares two saved reports
 * (docs/offline-eval.md). No model, sign-in, network or container.
 *
 *   bun scripts/offline-eval.ts --out after.json
 *   bun scripts/offline-eval.ts --tree ../before --out before.json
 *   bun scripts/offline-eval.ts compare before.json after.json
 *   bun scripts/offline-eval.ts from-native /var/tmp/eval --side fixed --out live.json
 *   bun scripts/offline-eval.ts from-route eval.json --out live.json
 *
 * Ends with 0 when all is well, 1 on a regression or a new fault, 2 when a report cannot be used.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fromNative, fromRoute } from "./offline-eval/live.ts";
import * as Markdown from "./offline-eval/markdown.ts";
import { compare, parse, type Report, Unusable } from "./offline-eval/report.ts";
import { revisionOf } from "./offline-eval/revision.ts";
import { evaluate, hasNewFault } from "./offline-eval/suite.ts";

const read = (file: string) => {
  try {
    return parse(readFileSync(file, "utf8"), file);
  } catch (error) {
    if (error instanceof Unusable) throw error;

    throw new Unusable(`${file} cannot be read: ${String(error)}`);
  }
};

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      markdown: { type: "string" },
      tree: { type: "string" },
      repeat: { type: "string", default: "1" },
      side: { type: "string", default: "fixed" },
    },
  });

  const [command = "run", first = "", second = ""] = positionals;

  const show = (page: string) => {
    if (values.markdown !== undefined) writeFileSync(values.markdown, page);

    console.log(page);
  };

  const save = (report: Report) => {
    if (values.out !== undefined) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);

    show(Markdown.ofReport(report));
  };

  switch (command) {
    case "run": {
      const repeat = Number(values.repeat);

      if (!Number.isInteger(repeat) || repeat < 1) throw new Unusable("--repeat needs 1 or more");

      const report = await evaluate({
        tree: resolve(values.tree ?? join(import.meta.dirname, "..")),
        repeat,
      });

      save(report);

      return hasNewFault(report) ? 1 : 0;
    }

    case "compare": {
      const after = read(second);

      // With `--tree` the second report has to be of that code as it is now.
      if (values.tree !== undefined && after.revision !== revisionOf(values.tree))
        throw new Unusable(
          `${second} is old: it is of ${after.revision}, and ${values.tree} is at ${revisionOf(values.tree)}`,
        );

      const result = compare(read(first), after);

      show(Markdown.ofComparison(result));

      return result.regressions.length > 0 ? 1 : 0;
    }

    case "from-native":
      save(fromNative(first, values.side));

      return 0;
    case "from-route":
      save(fromRoute(first));

      return 0;
    default:
      throw new Unusable(`No command ${command}. See docs/offline-eval.md.`);
  }
};

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
