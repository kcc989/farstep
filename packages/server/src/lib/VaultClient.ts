import { WorkerEnvironment } from "@alchemy.run/cloudflare";
import {
  CloudflareConnected,
  CloudflareCost,
  CloudflareStatus,
} from "@farstep/contract/Cloudflare";
import { DeploymentUpdate } from "@farstep/contract/Update";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";
import { AppError, ErrorQuery } from "./AppErrors.ts";
import { Live } from "./DeployRisks.ts";
import { AppUsage } from "./AppUsage.ts";
import { LiveQuery } from "./LiveSites.ts";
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
  const removal = Schema.encodeSync(Schema.fromJsonString(Vault.RemovePreview));
  const production = Schema.encodeSync(Schema.fromJsonString(Vault.ReadProduction));
  const query = Schema.encodeSync(Schema.fromJsonString(ErrorQuery));
  const liveQuery = Schema.encodeSync(Schema.fromJsonString(LiveQuery));
  const grant = Schema.encodeSync(Schema.fromJsonString(Vault.PreviewGrant));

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
    /** The version of this Farstep, what is newer, and the update that goes on. */
    update: (refresh: boolean) =>
      call(refresh ? "/update/look" : "/update", DeploymentUpdate).pipe(Effect.orDie),
    startUpdate: call("/update/start", DeploymentUpdate).pipe(Effect.orDie),
    keepUpdateSignIn: (keep: boolean) =>
      call(keep ? "/update/keep" : "/update/forget", DeploymentUpdate).pipe(Effect.orDie),
    cancelUpdate: call("/update/cancel", DeploymentUpdate).pipe(Effect.orDie),
    adopt: (input: Vault.Adopt) => call("/adopt", Schema.Null, adopt(input)).pipe(Effect.orDie),
    /** Delete all that a preview made. False: something is left. */
    removePreview: (prefix: string, owner: Vault.PreviewOwner) =>
      call("/preview/cleanup", Schema.Boolean, removal({ prefix, owner })),
    /** Workers as they are in production; null: Cloudflare did not say. */
    production: (workers: ReadonlyArray<string>) =>
      call("/production", Schema.NullOr(Schema.Array(Live)), production({ workers })),
    errors: (asked: ErrorQuery) => call("/errors", Schema.Array(AppError), query(asked)),
    usage: (asked: ErrorQuery) => call("/usage", Schema.Array(AppUsage), query(asked)),
    /** Where these Workers answer. */
    live: (asked: LiveQuery) => call("/live", Schema.Array(Schema.String), liveQuery(asked)),
    /**
     * Sends a deploy step's request to Cloudflare with the token, if the Vault allows it.
     * `preview`: the step is a preview's, and may touch only what is the preview's own.
     */
    forward: (request: Request, headers: Headers, preview: Vault.PreviewGrant | null = null) => {
      const sent = new Headers(headers);

      // Only from here: the step's own headers are in `headers`.
      sent.delete(Vault.FORWARD_PREVIEW);

      if (preview !== null) sent.set(Vault.FORWARD_PREVIEW, encodeURIComponent(grant(preview)));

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
