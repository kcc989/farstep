import { AsyncResult } from "effect/reactivity";

type Result = AsyncResult.AsyncResult<unknown, unknown>;

/**
 * Whether a value is still on its way, so that a page shows "Loading" and not an empty field or
 * "none". An answer that this browser kept from an earlier visit (`persist`) can be old, so a form
 * waits for the new one. After the first answer of this page load it is never loading again: a
 * later fetch must not take a form away from under the person who types in it.
 *
 * A query with no arguments (`undefined`) never starts, so leave it out.
 */
export const isLoading = (...results: ReadonlyArray<Result>) =>
  results.some(
    (result) =>
      AsyncResult.isInitial(result) ||
      (AsyncResult.isSuccess(result) &&
        result.waiting &&
        result.timestamp < globalThis.performance.timeOrigin),
  );
