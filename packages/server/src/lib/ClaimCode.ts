import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The header that carries the claim code on the first claim. */
export const CLAIM_CODE_HEADER = "x-claim-code";

/**
 * The claim code (FARSTEP_CLAIM_CODE) that `bun run setup` makes for a new
 * deployment. With one set, only a client that knows it can claim the
 * deployment, so a stranger who finds the workers.dev URL first cannot. Empty
 * keeps the old rule: the first token claims. Read at call time: the env is
 * empty at plan time.
 */
export const make = Effect.gen(function* () {
  const env = yield* WorkerEnvironment;

  return () =>
    Schema.decodeUnknownOption(Schema.String)(env["FARSTEP_CLAIM_CODE"]).pipe(
      Option.map((code) => code.trim()),
      Option.getOrElse(() => ""),
    );
});

/** True when the presented code opens the claim. Compares in constant time. */
export const accepts = (expected: string, presented: string) => {
  if (expected === "") return true;

  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(presented.trim());

  if (a.length !== b.length) return false;

  let diff = 0;

  for (let index = 0; index < a.length; index++) diff |= (a[index] ?? 0) ^ (b[index] ?? 0);

  return diff === 0;
};
