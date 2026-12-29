import type { Pipeline } from "@farstep/contract/Checks";
import { expect, it } from "vitest";
import * as DeployWait from "./DeployWait.ts";

const run = (sha: string, createdAt: number, over: Partial<Pipeline> = {}): Pipeline => ({
  id: `p-${sha}-${createdAt}`,
  repository: "notes",
  sha,
  branch: "main",
  trigger: "merge",
  state: "queued",
  steps: [],
  note: null,
  createdAt,
  startedAt: null,
  endedAt: null,
  ...over,
});

it("waits for the newer deploy when a newer merge took the place of its own", () => {
  const a = run("a", 1, { state: "running" });
  const b = run("b", 2, { state: "cancelled" });
  const c = run("c", 3);

  expect(DeployWait.runFor([run("b", 2), a], "b")?.sha).toBe("b");
  // The older one that still runs does not have this commit.
  expect(DeployWait.runFor([c, b, a], "b")).toBe(c);

  const d = run("d", 4);

  expect(DeployWait.runFor([d, { ...c, state: "cancelled" }, b, a], "b")).toBe(d);
  expect(DeployWait.runFor([run("b", 5, { trigger: "manual" }), c, b, a], "b")).toBe(c);
  expect(DeployWait.runFor([b, a], "b")).toBe(b);
});
