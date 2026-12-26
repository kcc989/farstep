import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Box from "./Box.ts";
import { METERS } from "./CloudflareCost.ts";

/**
 * What the container of one thread costs. Cloudflare bills the memory and the disk for all the time
 * that a container is up, and the processor for what is used. The container counts its own processor
 * time, so this needs no token of the account. The price is the list price, without the amounts that
 * the plan includes: those belong to the whole account.
 */

/** Where the last count stopped. The next one bills from there. */
export const Reading = Schema.Struct({
  at: Schema.Number,
  /** Processor time since the container started. */
  cpuSeconds: Schema.Number,
  memoryGib: Schema.Number,
  diskGb: Schema.Number,
});

export type Reading = typeof Reading.Type;

/** What was used between two readings. */
export interface Used {
  readonly usd: number;
  readonly cpuSeconds: number;
}

/** The first reading of a container that started at this time. */
export const begin = (machine: Box.Machine, at: number): Reading => ({
  at,
  cpuSeconds: 0,
  ...Box.billedSize(machine),
});

/** Seconds of processor time in the kernel's `cpu.stat`, or null. */
export const cpuIn = (stat: string) => {
  const micros = /^usage_usec (\d+)$/m.exec(stat)?.[1];

  return micros === undefined ? null : Number(micros) / 1_000_000;
};

export const between = (last: Reading, at: number, cpuSeconds: number): Used => {
  const hours = Math.max(0, at - last.at) / 3_600_000;
  // A lower count is of a container that started again.
  const cpu = cpuSeconds < last.cpuSeconds ? cpuSeconds : cpuSeconds - last.cpuSeconds;

  return {
    cpuSeconds: cpu,
    usd:
      (cpu / 60) * METERS["containers-cpu"].price +
      hours * last.memoryGib * METERS["containers-memory"].price +
      hours * last.diskGb * METERS["containers-disk"].price,
  };
};

/** Read the processor time of a container that runs. Null when it does not say. */
export const read = (box: Cloudflare.ContainerClient) =>
  Box.run(box, ["cat", "/sys/fs/cgroup/cpu.stat"], { limit: Duration.seconds(5) }).pipe(
    Effect.map(({ stdout }) => cpuIn(stdout)),
    Effect.orElseSucceed(() => null),
  );
