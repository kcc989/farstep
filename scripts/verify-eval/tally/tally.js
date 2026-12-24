#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parse, table, totals } from "./report.js";

const [command, ...args] = process.argv.slice(2);

const usage = "Usage: tally report <file.csv>";

try {
  if (command !== "report" || args.length !== 1) throw new Error(usage);

  console.log(table(totals(parse(readFileSync(args[0], "utf8")))));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
