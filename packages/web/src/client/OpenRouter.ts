import { AuthStep } from "@farstep/contract/Credential";
import { CredentialId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Query, UiRpc } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";

/**
 * "Sign in with OpenRouter": OAuth PKCE, https://openrouter.ai/docs/use-cases/oauth-pkce.
 * OpenRouter sends the owner back to the page they left, Settings > Models or the welcome
 * flow, with a code; the page swaps it for a key and saves the key through the normal sign-in.
 */
const VERIFIER_KEY = "farstep.openrouter.verifier";
const RENEW_KEY = "farstep.openrouter.renew";
const WELCOME_PATH = "/welcome";
const SETTINGS_PATH = "/settings";

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const challengeOf = async (verifier: string) =>
  base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );

/** Go to OpenRouter's consent page. It returns to this page. */
export const StartOpenRouter = Command.make(
  "farstep/StartOpenRouter",
  /** The credential to replace, or "" for a new one. */
  { args: { renew: Schema.String } },
  ({ renew }) =>
    Effect.promise(async () => {
      const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));

      sessionStorage.setItem(VERIFIER_KEY, verifier);
      sessionStorage.setItem(RENEW_KEY, renew);

      const url = new URL("https://openrouter.ai/auth");

      const back = globalThis.location.pathname === WELCOME_PATH ? WELCOME_PATH : SETTINGS_PATH;

      url.searchParams.set("callback_url", `${globalThis.location.origin}${back}`);
      url.searchParams.set("code_challenge", await challengeOf(verifier));
      url.searchParams.set("code_challenge_method", "S256");

      globalThis.location.assign(url.toString());
    }),
);

const KeyResponse = Schema.Struct({ key: Schema.String });

const exchange = (code: string, verifier: string) =>
  Effect.tryPromise(async () => {
    const response = await fetch("https://openrouter.ai/api/v1/auth/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
    });

    if (!response.ok) throw new Error(`OpenRouter answered ${response.status}`);

    return response.json();
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(KeyResponse)));

/** The code OpenRouter sent back, once: the URL is cleaned as it is read. */
const takeReturn = Effect.sync(() => {
  const url = new URL(globalThis.location.href);

  const code = [SETTINGS_PATH, WELCOME_PATH].includes(url.pathname)
    ? url.searchParams.get("code")
    : null;

  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  const renew = sessionStorage.getItem(RENEW_KEY) ?? "";

  if (code === null) return null;

  url.searchParams.delete("code");
  globalThis.history.replaceState(null, "", url.toString());
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(RENEW_KEY);

  return verifier === null ? null : { code, verifier, renew };
});

export const OpenRouterPhase = Schema.Literals(["none", "working", "done", "failed"]);

export const OpenRouterReturn = Schema.Struct({
  phase: OpenRouterPhase,
  message: Schema.String,
});

export type OpenRouterReturn = typeof OpenRouterReturn.Type;

const phase = (value: OpenRouterReturn): OpenRouterReturn => value;

/** Finish a return from OpenRouter, if this page load is one. */
export class FinishOpenRouter extends Query.StreamService<FinishOpenRouter>()(
  "farstep/FinishOpenRouter",
  { args: {}, success: OpenRouterReturn },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return () =>
        Stream.unwrap(
          Effect.gen(function* () {
            const back = yield* takeReturn;

            if (back === null) return Stream.make(phase({ phase: "none", message: "" }));

            const save = Stream.unwrap(
              exchange(back.code, back.verifier).pipe(
                Effect.map(({ key }) =>
                  UiRpc.wrapStream(
                    client.StartAuth(
                      back.renew === ""
                        ? { provider: "openrouter-key", label: "OpenRouter" }
                        : {
                            provider: "openrouter-key",
                            label: "OpenRouter",
                            credentialId: CredentialId.make(back.renew),
                          },
                    ),
                  ).pipe(
                    Stream.mapEffect((step) =>
                      AuthStep.match(step, {
                        NeedInput: ({ sessionId }) =>
                          client
                            .AuthInput({ sessionId, text: key })
                            .pipe(Effect.as(phase({ phase: "working", message: "" }))),
                        Done: () => Effect.succeed(phase({ phase: "done", message: "" })),
                        Failed: ({ reason }) =>
                          Effect.succeed(phase({ phase: "failed", message: reason })),
                        Progress: () => Effect.succeed(phase({ phase: "working", message: "" })),
                        OpenUrl: () => Effect.succeed(phase({ phase: "working", message: "" })),
                        ShowCode: () => Effect.succeed(phase({ phase: "working", message: "" })),
                      }),
                    ),
                  ),
                ),
              ),
            );

            return Stream.make(phase({ phase: "working", message: "" })).pipe(
              Stream.concat(save),
              Stream.catch((error) =>
                Stream.make(phase({ phase: "failed", message: String(error) })),
              ),
              Stream.takeUntil((value) => value.phase === "done" || value.phase === "failed"),
            );
          }),
        );
    }),
  );
}
