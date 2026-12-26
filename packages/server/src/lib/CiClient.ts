import { WorkerEnvironment } from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as ActionCalls from "./ActionCalls.ts";
import * as Checks from "./Checks.ts";

/** The Api's way to the Ci Worker, which runs the pipelines and the code of `.farstep/ci.ts`. */

/** The name of the binding in the Api Worker. */
export const BINDING = "CI";

class CiError extends Schema.TaggedError<CiError>()("CiError", { message: Schema.String }) {}

const isService = (value: unknown): value is Fetcher => Predicate.hasProperty(value, "fetch");

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Checks.RunRequest));

export const make = Effect.map(WorkerEnvironment, (env) => {
  const call = (path: string, body: string | null) =>
    Effect.tryPromise({
      try: async () => {
        const service: unknown = env[BINDING];

        if (!isService(service)) throw new Error("the Ci Worker is not bound");

        const response = await service.fetch(`https://ci.farstep.internal${path}`, {
          method: "POST",
          body,
        });

        const text = await response.text();

        if (!response.ok) throw new Error(`the Ci Worker answered ${response.status}`);

        return text;
      },
      catch: (cause) =>
        new CiError({ message: cause instanceof Error ? cause.message : String(cause) }),
    });

  return {
    start: (request: Checks.RunRequest) =>
      encodeRequest(request).pipe(
        Effect.flatMap((body) => call("/start", body)),
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Checks.Started))),
      ),
    /** The actions of a CI file that listen to events of the project. */
    listeners: (source: string) =>
      Schema.encodeEffect(Schema.fromJsonString(ActionCalls.ListRequest))({ source }).pipe(
        Effect.flatMap((body) => call("/listeners", body)),
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(ActionCalls.ListAnswer))),
      ),
    /** Run one of them. */
    react: (request: ActionCalls.RunRequest) =>
      Schema.encodeEffect(Schema.fromJsonString(ActionCalls.RunRequest))(request).pipe(
        Effect.flatMap((body) => call("/react", body)),
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(ActionCalls.RunAnswer))),
      ),
    /** Whether the Workflow still works on the pipeline. */
    alive: (instance: string) =>
      call(`/alive?instance=${instance}`, null).pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Checks.Alive))),
        Effect.map((answer) => answer.alive),
      ),
    stop: (instance: string) => call(`/stop?instance=${instance}`, null).pipe(Effect.asVoid),
  };
});
