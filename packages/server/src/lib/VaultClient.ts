import { WorkerEnvironment } from "@alchemy.run/cloudflare";
import {
  CloudflareConnected,
  CloudflareCost,
  CloudflareStatus,
} from "@farstep/contract/Cloudflare";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";
import * as Vault from "./Vault.ts";

/** The Api's way to the Vault Worker, which has the Cloudflare tokens and never gives one out. */

/** The name of the binding in the Api Worker. */
export const BINDING = "VAULT";

const ADDRESS = "https://vault.farstep.internal";

const isService = (value: unknown): value is Fetcher => Predicate.hasProperty(value, "fetch");

export const make = Effect.map(WorkerEnvironment, (env) => {
  const service = () => {
    const found: unknown = env[BINDING];

    if (!isService(found)) throw new Error("the Vault Worker is not bound");

    return found;
  };

  /** Fails only with words for the person. Anything else is a fault of the deployment. */
  const call = <S extends Schema.Codec<unknown, unknown>>(
    path: string,
    answer: S,
    body: string | null = null,
  ) =>
    Effect.promise(async () => {
      const response = await service().fetch(`${ADDRESS}${path}`, { method: "POST", body });

      return { status: response.status, text: await response.text() };
    }).pipe(
      Effect.flatMap(({ status, text }) => {
        if (status === 422) return Effect.fail(new CloudflareError({ message: text }));

        return status === 200
          ? Schema.decodeEffect(Schema.fromJsonString(answer))(text).pipe(Effect.orDie)
          : Effect.die(new Error(`the Vault Worker answered ${status}`));
      }),
    );

  const connect = Schema.encodeSync(Schema.fromJsonString(Vault.Connect));
  const readCost = Schema.encodeSync(Schema.fromJsonString(Vault.ReadCost));
  const adopt = Schema.encodeSync(Schema.fromJsonString(Vault.Adopt));

  return {
    status: call("/status", CloudflareStatus).pipe(Effect.orDie),
    connect: (input: typeof Vault.Connect.Type) =>
      call("/connect", CloudflareConnected, connect(input)),
    disconnect: call("/disconnect", CloudflareStatus).pipe(Effect.orDie),
    cost: (refresh: boolean) =>
      call("/cost", CloudflareCost, readCost({ refresh })).pipe(Effect.orDie),
    connectCost: (token: string) =>
      call("/cost/connect", CloudflareCost, connect({ token, accountId: null })),
    disconnectCost: call("/cost/disconnect", CloudflareCost).pipe(Effect.orDie),
    adopt: (input: Vault.Adopt) => call("/adopt", Schema.Null, adopt(input)).pipe(Effect.orDie),
    /** Sends a deploy step's request to Cloudflare with the token, if the Vault allows it. */
    forward: (request: Request, headers: Headers) => {
      const sent = new Headers(headers);

      sent.set(Vault.FORWARD_URL, request.url);

      return Effect.tryPromise(() =>
        service().fetch(`${ADDRESS}/forward`, {
          method: request.method,
          headers: sent,
          body: request.method === "GET" || request.method === "HEAD" ? null : request.body,
          redirect: "manual",
        }),
      );
    },
  };
});
