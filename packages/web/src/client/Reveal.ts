/**
 * The pace at which an answer appears while the model writes it. Text comes from the server
 * in clumps (a network read, a poll); shown as it comes, it stutters. Here the shown part
 * follows what has arrived at a speed that changes slowly, so words appear at an even rate.
 */
export interface Pace {
  /** How many characters are out. Fractional: a frame often adds less than one. */
  readonly shown: number;
  /** Characters a second. */
  readonly speed: number;
}

export const START: Pace = { shown: 0, speed: 0 };

/** How far behind the newest text the shown text stays: enough to bridge the gap to the next clump. */
const BEHIND_MS = 450;

/** The same once the answer is complete: what is left comes out quickly. */
const BEHIND_ENDED_MS = 140;

/** How slowly the speed follows the arrival rate. */
const SPEED_EASE_MS = 300;

/** The slowest speed, so the last characters do not crawl. */
const MIN_SPEED = 40;

const MIN_SPEED_ENDED = 400;

/** Longest step one frame may stand for: a hidden tab wakes up with the whole gap at once. */
const MAX_FRAME_MS = 1000;

export const advance = (pace: Pace, arrived: number, ended: boolean, elapsedMs: number): Pace => {
  const elapsed = Math.min(MAX_FRAME_MS, Math.max(0, elapsedMs));
  const left = arrived - pace.shown;

  if (left <= 0) return { shown: arrived, speed: pace.speed };

  const wanted = (left / (ended ? BEHIND_ENDED_MS : BEHIND_MS)) * 1000;
  const eased = ended ? 1 : 1 - Math.exp(-elapsed / SPEED_EASE_MS);
  const speed = pace.speed + (wanted - pace.speed) * eased;
  const step = (Math.max(speed, ended ? MIN_SPEED_ENDED : MIN_SPEED) * elapsed) / 1000;

  return { shown: Math.min(arrived, pace.shown + step), speed };
};

/** The longest run without a space that waits to be whole. Longer runs (CJK, a URL) come out in parts. */
const LONGEST_WORD = 24;

/**
 * Where to cut `text` when `shown` characters are out: at the end of a whole word, so no word
 * starts on one line and jumps to the next as it grows. `whole` takes the last word as it is.
 */
export const cutAt = (text: string, shown: number, whole: boolean) => {
  const end = Math.min(text.length, Math.floor(shown));

  if (end === text.length && whole) return end;

  for (let at = end; at > 0 && at > end - LONGEST_WORD; at -= 1)
    if (/\s/.test(text.charAt(at - 1))) return at;

  if (end < LONGEST_WORD) return 0;

  // Never between the halves of one character.
  return /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end;
};
