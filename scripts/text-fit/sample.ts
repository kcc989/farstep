/** What the checks of both apps share: the sample server with long names, and how they report. */
import { mkdirSync, rmSync } from "node:fs";

export const TOKEN = "devtoken";

/** One text that does not fit, with where it was seen. */
export interface Seen {
  /** The screen, its size, and what was pressed on it. */
  readonly on: string;
  /** The same for one fault on many screens. */
  readonly same: string;
  readonly what: string;
}

/** An empty folder for what a run writes. */
export const freshFolder = (path: string) => {
  rmSync(path, { recursive: true, force: true });

  mkdirSync(path, { recursive: true });

  return path;
};

/** Waits until a server is up. */
export const answers = async (address: string) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const up = await fetch(address).then(
      () => true,
      () => false,
    );

    if (up) return;

    await Bun.sleep(100);
  }

  throw new Error(`${address} does not answer.`);
};

/** The sample server (scripts/dev-api.ts), where each name is too long for its place. */
export const startSample = async (port: number) => {
  const server = Bun.spawn(["bun", "scripts/dev-api.ts"], {
    env: {
      ...process.env,
      PORT: String(port),
      FARSTEP_DEV_TOKEN: TOKEN,
      FARSTEP_DEV_LONG: "1",
      FARSTEP_DEV_EXTENSION: "1",
      FARSTEP_DEV_HOLDS: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  // Also after an error: the next run must not find an old server.
  process.on("exit", () => server.kill());

  const address = `http://localhost:${port}`;

  await answers(address);

  return { address, stop: () => server.kill() };
};

/** Does `run` for each item, `width` at a time. */
export const each = async <A>(
  items: ReadonlyArray<A>,
  width: number,
  run: (item: A, index: number) => Promise<void>,
) => {
  const waiting = [...items.entries()];

  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
        await run(next[1], next[0]);
    }),
  );
};

/** Prints each fault once, and ends the run. */
export const report = (seen: ReadonlyArray<Seen>, screens: number, pictures: string): never => {
  const faults = Map.groupBy(seen, ({ same }) => same);

  for (const [first, ...rest] of faults.values()) {
    if (first === undefined) continue;

    console.log(`${first.on}: ${first.what}`);

    if (rest.length > 0) console.log(`  and ${rest.length} more, such as ${rest.at(-1)?.on}`);
  }

  console.log(
    faults.size === 0
      ? `All text fits, on ${screens} screens.`
      : `${faults.size} texts do not fit. The pictures are in ${pictures}. See “Text in its box” in DESIGN.md.`,
  );

  process.exit(faults.size === 0 ? 0 : 1);
};
