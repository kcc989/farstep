import { describe, expect, it } from "vitest";
import { type Usage, isResource, linesOf } from "./CloudflareCost.ts";

const at = { prefix: "farstep", stage: "prod" };

const NONE: Usage = {
  workers: [],
  objects: [],
  periodic: [],
  objectStorage: [],
  containers: [],
  bucketOperations: [],
  bucketStorage: [],
  repoOperations: [],
  repoStorage: [],
  workflows: [],
};

const lineOf = (usage: Partial<Usage>, id: string, applications: ReadonlyArray<string> = []) =>
  linesOf(at, { ...NONE, ...usage }, new Set(applications), "2026-12-22").find(
    (line) => line.id === id,
  );

const memory = (applicationId: string, hours: number) => ({
  dimensions: { applicationId },
  sum: {
    cpuTimeSec: 0,
    allocatedMemory: hours * 3600 * 2 ** 30,
    allocatedDisk: 0,
    txBytes: 0,
  },
});

const requests = (scriptName: string, namespaceId: string, count: number) => ({
  dimensions: { scriptName, namespaceId, type: "jsrpc" },
  sum: { requests: count },
});

const push = (repositoryNamespace: string) => ({
  dimensions: { repositoryNamespace, eventType: "push" },
  count: 1,
});

describe("isResource", () => {
  it("tells this deployment from other stages, copies and apps", () => {
    expect(isResource(at, "api", "farstep-api-prod-pses7r5ialkftzbu")).toBe(true);
    expect(isResource(at, "api", "farstep-api-diag-pses7r5ialkftzbu")).toBe(false);
    expect(isResource(at, "api", "farstep-two-api-prod-pses7r5ialkftzbu")).toBe(false);
    expect(isResource(at, "api", "farstep-core-staging")).toBe(false);
  });

  it("knows a name that was cut to fit", () => {
    const long = { prefix: "a-very-long-name-for-one-copy", stage: "prod" };
    const cut = `${"a-very-long-name-for-one-copy-programs-prod-".slice(0, 30)}abcdefgh${"x".repeat(16)}`;

    expect(isResource(long, "api", cut)).toBe(false);

    const bucket = `${"a-very-long-name-for-one-copy-pipelineworkspaces-prod-".slice(0, 51)}abcdefgh${"x".repeat(16)}`;

    expect(isResource(long, "pipelineworkspaces", bucket)).toBe(true);
  });
});

describe("linesOf", () => {
  it("costs nothing inside the included amount", () => {
    const line = lineOf({ containers: [memory("ours", 20)] }, "containers-memory", ["ours"]);

    expect(line?.used).toBeCloseTo(20);
    expect(line?.costUsd).toBe(0);
  });

  it("shares the account's charge by usage", () => {
    const line = lineOf(
      { containers: [memory("ours", 75), memory("other", 50)] },
      "containers-memory",
      ["ours"],
    );

    // 125 hours, 25 included: 100 hours at $0.009 are $0.90, and 60% of it is ours.
    expect(line?.accountUsed).toBeCloseTo(125);
    expect(line?.costUsd).toBeCloseTo(0.54);
  });

  it("counts requests whose Worker Cloudflare does not know by their namespace", () => {
    const line = lineOf(
      {
        objects: [
          requests("farstep-api-prod-pses7r5ialkftzbu", "threads", 10),
          requests("__unknown__", "threads", 5),
          requests("other", "theirs", 100),
        ],
      },
      "objects-requests",
    );

    expect(line?.used).toBe(15);
    expect(line?.accountUsed).toBe(115);
  });

  it("counts the repositories of its own stage only", () => {
    const repoOperations = ["farstep-memory", "farstep-memory-diag", "farstep-code-diag"].map(push);

    const used = (stage: string) =>
      linesOf(
        { prefix: "farstep", stage },
        { ...NONE, repoOperations },
        new Set(),
        "2026-12-22",
      ).find((line) => line.id === "artifacts-operations")?.used ?? 0;

    expect(used("prod")).toBeGreaterThan(0);
    expect(used("diag")).toBe(2 * used("prod"));
  });

  it("averages each day's stored peak over a month", () => {
    const day = {
      dimensions: { bucketName: "farstep-snapshots-prod-ysu3wjv4kbiyb2y2" },
      max: { payloadSize: 30e9, metadataSize: 0 },
    };

    expect(lineOf({ bucketStorage: [day, day] }, "r2-storage")?.used).toBeCloseTo(2);
  });
});
