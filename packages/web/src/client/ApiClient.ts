import { Api } from "@farstep/contract/Api";
import { RESTORING_HEADER } from "@farstep/contract/Backup";
import { VERSION_HEADER } from "@farstep/contract/Version";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc";
import * as Session from "./Session.ts";

/** The typed client for the one RPC contract. Every client uses the same group. */
export class ApiClient extends Context.Service<
  ApiClient,
  RpcClient.FromGroup<typeof Api, RpcClientError.RpcClientError>
>()("farstep/ApiClient") {
  static readonly layer = Layer.effect(ApiClient, RpcClient.make(Api)).pipe(
    // The URL is read when the layer is built, after entry.ts has learned it.
    Layer.provide(
      Layer.unwrap(
        Effect.sync(() =>
          RpcClient.layerProtocolHttp({
            url: `${Session.apiUrl()}/rpc`,
            transformClient: (client) =>
              client.pipe(
                HttpClient.mapRequest((request) =>
                  HttpClientRequest.setHeaders(request, Session.apiHeaders()),
                ),
                HttpClient.tap(({ headers }) =>
                  Effect.sync(() => {
                    Session.noteVersion(headers[VERSION_HEADER]);

                    if (headers[RESTORING_HEADER] !== undefined) Session.noteRestoring();
                  }),
                ),
              ),
          }),
        ),
      ),
    ),
    Layer.provide([
      RpcSerialization.layerNdjson,
      FetchHttpClient.layer,
      Layer.succeed(FetchHttpClient.Fetch, Session.accessAwareFetch),
    ]),
  );
}
