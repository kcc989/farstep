import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { type Report } from "./report.ts";
import { load, type Server } from "./server.ts";
import { evaluate, hasNewFault } from "./suite.ts";

const tree = join(import.meta.dirname, "../..");

let server: Server;
let report: Report;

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
});
