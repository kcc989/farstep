import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { CommandTimeout, instanceFor, machineFor, readUse, run, sizeFor } from "./Box.ts";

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

describe("readUse", () => {
  it("sees a quiet workspace whose files are all saved", () => {
    expect(readUse("0.02\nsaved\nrests\n")).toEqual({ busy: false, saved: true, waits: false });
  });

  it("sees a command that still runs, and files newer than the save", () => {
    expect(readUse("0.84\nchanged\nwaits\n")).toEqual({ busy: true, saved: false, waits: true });
  });

  it("saves again when it cannot read the workspace", () => {
    expect(readUse("")).toEqual({ busy: false, saved: false, waits: false });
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
