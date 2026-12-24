import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { compare, parse, type Report, stable } from "./report.ts";
import { SCENARIOS } from "./scenarios.ts";
import { load, type Server } from "./server.ts";
import { evaluate, hasNewFault } from "./suite.ts";

const tree = join(import.meta.dirname, "../..");

let server: Server;
let report: Report;

const place = { provider: "claude-subscription", cache: "warm" } as const;

/** The checks of one case that fail on a changed copy of the server's code. */
const failing = async (id: string, change: Partial<Server>) => {
  const result = await SCENARIOS.find((one) => one.id === id)?.good({
    ...place,
    server: { ...server, ...change },
  });

  return result?.checks.flatMap(({ name, ok }) => (ok ? [] : [name]));
};

beforeAll(async () => {
  server = await load(tree);
  report = await evaluate({ tree, repeat: 1, server });
}, 60_000);

describe("the offline suite on this code", () => {
  it("has no fault that is not written down, and catches each bad trace", () => {
    expect(hasNewFault(report)).toBe(false);
    expect(report.controls.filter((one) => !one.caught)).toEqual([]);
    expect(report.controls.length).toBeGreaterThan(20);
  });

  it("gives the same report again, which can be saved and compared", async () => {
    const again = await evaluate({ tree, repeat: 1, server });

    expect(stable(again)).toEqual(stable(report));
    expect(compare(parse(JSON.stringify(report)), again).regressions).toEqual([]);
  }, 60_000);

  it("finds a regression: the task goes to the agent again after a restart", async () => {
    const sends = (host: Parameters<Server["Cli"]["claudeAdapter"]>[0]) =>
      server.Cli.claudeAdapter({ ...host, saveOffset: () => host.saveOffset("lost", 1) });

    const worse = await evaluate({
      tree,
      repeat: 1,
      server: { ...server, Cli: { ...server.Cli, claudeAdapter: sends } },
    });

    const { regressions } = compare(report, worse);

    expect(regressions.join("\n")).toContain("restart-container | claude-subscription");
    expect(regressions.join("\n")).toContain("the prompt is delivered once");
    expect(regressions.join("\n")).not.toContain("antigravity");
  }, 60_000);
});

const label = (text: string) => text.replace(/\S[^\n]*(?=Merge the open)/, "Schedule: ");

/* It is gone when the code is right, whether or not this code is right yet. */
describe("the checks that the known fault fails", () => {
  it("pass when scheduled text has a label of its own", async () => {
    const Thread: Server["Thread"] = {
      ...server.Thread,
      carryOf: (entries, why) => label(server.Thread.carryOf(entries, why)),
    };

    const Recent: Server["Recent"] = {
      ...server.Recent,
      recentOf: (entries) => label(server.Recent.recentOf(entries)),
    };

    expect(await failing("conflicting-sources", { Recent, Thread })).toEqual([]);
  });
});

/** Counts of a detector that is not in this checkout, or one that is wrong. */
const detector =
  (episodes: number): Server["repeatsIn"] =>
  () => ({ episodes, maxDepth: 6, ineligible: 7 });

it("tells a detector that takes polling for a loop, and one that finds nothing", async () => {
  expect(await failing("repetition-versus-progress", { repeatsIn: detector(1) })).toEqual([
    "polling is no episode",
    "a read after an edit is no episode",
  ]);
  expect(await failing("repetition-versus-progress", { repeatsIn: detector(0) })).toEqual([
    "an unchanged loop is one episode",
  ]);
});
