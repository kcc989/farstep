import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/**
 * The data key that seals secrets at rest (a 32-byte hex Worker secret,
 * generated once by Alchemy). Read at call time: the env is empty at plan time.
 */
export const dataKey = Effect.gen(function* () {
  const env = yield* WorkerEnvironment;

  return () =>
    Redacted.make(
      Schema.decodeUnknownOption(Schema.String)(env["FARSTEP_DATA_KEY"]).pipe(
        Option.getOrElse(() => ""),
      ),
    );
});
