/**
 * A new workers.dev address does not answer at once. For up to a minute some of Cloudflare's
 * locations say that there is no Worker, between good answers of others. An agent that opens the
 * preview then reads that the change is broken, so nobody is told of the address before it answers.
 */

/** 1042: no Worker is here. 1104: its script is not here yet. An app's own error is 1101. */
const NOT_THERE = /^error code: (?:1042|1104)\b|There is nothing here yet/;

/** Good answers in a row. */
const STEADY = 5;

const PAUSE_MS = 1000;

/** What the app itself says does not matter, only that the app says it. */
const answers = async (address: string, get: typeof fetch) => {
  try {
    const response = await get(address, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });

    if (response.ok) {
      await response.body?.cancel();

      return true;
    }

    return !NOT_THERE.test(await response.text());
  } catch {
    return false;
  }
};

/** Waits until each address answers, but not longer than `limit`. False: one does not yet. */
export const settled = async (
  addresses: ReadonlyArray<string>,
  limit: number,
  get: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = (ms) => scheduler.wait(ms),
): Promise<boolean> => {
  const until = Date.now() + limit;

  const all = await Promise.all(
    addresses.map(async (address) => {
      let row = 0;

      while (Date.now() < until) {
        row = (await answers(address, get)) ? row + 1 : 0;

        if (row === STEADY) return true;

        await wait(PAUSE_MS);
      }

      return false;
    }),
  );

  return all.every(Boolean);
};
