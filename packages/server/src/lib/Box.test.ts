import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import {
  agentUse,
  CommandTimeout,
  instanceFor,
  keepUp,
  machineFor,
  readUse,
  run,
  sizeFor,
} from "./Box.ts";

describe("run", () => {
  it("fails when the workspace never answers", async () => {
    // SAFETY: `run` uses only `exec` of the client, and only `output` of the process.
    const box = Object.assign({} as Cloudflare.ContainerClient, {
      exec: () => Effect.succeed({ output: () => Effect.never }),
    });

    const failed = run(box, ["true"], { limit: Duration.millis(10) }).pipe(Effect.flip);

    // SAFETY: nothing here reaches a container, so no runtime context is needed.
    expect(await Effect.runPromise(failed as Effect.Effect<unknown>)).toBeInstanceOf(
      CommandTimeout,
    );
  });
});

describe("keepUp", () => {
  it("gives a container that runs its idle time again, and leaves a stopped one", async () => {
    const set: Array<number | bigint> = [];

    const box = (running: boolean) =>
      // SAFETY: `keepUp` uses only these two of the client.
      Object.assign({} as Cloudflare.ContainerClient, {
        running: Effect.succeed(running),
        setInactivityTimeout: (ms: number | bigint) => Effect.sync(() => void set.push(ms)),
      });

    // SAFETY: nothing here reaches a container, so no runtime context is needed.
    const start = (running: boolean) =>
      Effect.runPromise(keepUp(box(running)) as Effect.Effect<void>);

    await start(false);
    expect(set).toEqual([]);

    await start(true);
    expect(set).toHaveLength(1);
    // Longer than the time between two looks of the thread.
    expect(Number(set[0])).toBeGreaterThan(5 * 60 * 1000);
  });
});

describe("readUse", () => {
  it("sees a quiet workspace whose files are all saved", () => {
    expect(readUse("0.02\nsaved\nrests\n")).toEqual({
      busy: false,
      saved: true,
      waits: false,
      gone: false,
    });
  });

  it("sees a command that still runs, and files newer than the save", () => {
    expect(readUse("0.84\nchanged\nwaits\n")).toEqual({
      busy: true,
      saved: false,
      waits: true,
      gone: false,
    });
  });

  it("saves again, and calls nothing cut off, when it cannot read the workspace", () => {
    expect(readUse("")).toEqual({ busy: false, saved: false, waits: false, gone: false });
  });
});

describe("agentUse", () => {
  it("tells work in the background from none, and from work that ended with its process", () => {
    const dir = mkdtempSync(join(tmpdir(), "farstep-use-"));
    const look = () => execFileSync("sh", ["-c", agentUse(dir)], { encoding: "utf8" }).trim();

    expect(look()).toBe("gone");

    writeFileSync(join(dir, "pid"), `${process.pid}\n`);
    expect(look()).toBe("rests");

    writeFileSync(join(dir, "background"), "1\n");
    expect(look()).toBe("waits");

    // Above the highest process id of Linux. A process that was killed leaves its files.
    writeFileSync(join(dir, "pid"), "99999999\n");
    expect(look()).toBe("gone");
  });
});

describe("sizeFor", () => {
  it("gives a project the size it chose", () => {
    expect(sizeFor("standard-3", 0)).toBe("standard-3");
    expect(sizeFor("standard-1", 5e9)).toBe("standard-1");
  });

  it("keeps a disk that holds the save when the project chose a smaller one", () => {
    expect(sizeFor("basic", 6e9)).toBe("standard-2");
    expect(sizeFor("standard-1", 19e9)).toBe("standard-4");
  });
});

describe("instanceFor", () => {
  it("gives the default size more CPU than Cloudflare's, and leaves the others as they are", () => {
    expect(instanceFor("standard-1")).toEqual({ vcpu: 4, memoryMib: 4096, diskMb: 8000 });
    expect(instanceFor("standard-2")).toMatchObject({ vcpu: 4, memoryMib: 6144 });
    expect(instanceFor("standard-3")).toMatchObject({ vcpu: 4, memoryMib: 8192 });
    expect(instanceFor("standard-4")).toBe("standard-4");
  });
});

describe("machineFor", () => {
  it("gives a project chat less memory, only on the default size", () => {
    expect(machineFor("standard-1", 0, true)).toBe("chat");
    expect(machineFor("standard-1", 0, false)).toBe("standard-1");
    expect(machineFor("standard-3", 0, true)).toBe("standard-3");
  });

  it("keeps a disk that holds the save of a project chat", () => {
    expect(machineFor("standard-1", 6e9, true)).toBe("standard-2");
  });
});
