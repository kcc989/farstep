/**
 * Cloudflare keeps the snapshots of a container after its application is gone. Alchemy removes
 * them with a sign-in that can write to the whole registry, so a test cannot do it by itself.
 */
import { deleteSnapshotImages } from "@alchemy.run/cloudflare/Containers/ContainerSnapshots";
import { fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

export const deleteSnapshots = (token: string, accountId: string, applicationId: string) =>
  Effect.runPromise(
    deleteSnapshotImages(accountId, applicationId).pipe(
      Effect.catchTag("ContainerApplicationNotFound", () => Effect.void),
      Effect.provide(
        Layer.merge(fromApiToken({ apiToken: Redacted.make(token) }), FetchHttpClient.layer),
      ),
    ),
  );
