import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * The commit this Worker was built from (FARSTEP_BUILD, short). A busy Durable
 * Object keeps its old code for minutes after a deploy, so logs name the build.
 * Read at call time: the env is empty at plan time.
 */
export const version = Effect.gen(function* () {
  const env = yield* WorkerEnvironment;

  return () =>
    Schema.decodeUnknownOption(Schema.String)(env["FARSTEP_BUILD"]).pipe(
      Option.map((sha) => sha.slice(0, 7)),
      Option.getOrElse(() => "local"),
    );
});
