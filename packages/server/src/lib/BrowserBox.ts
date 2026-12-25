import type * as Cloudflare from "@alchemy.run/cloudflare";
import {
  BROWSER_PORT,
  BrowserController,
  BrowserElement,
  type BrowserFrame,
  type BrowserInput,
  type BrowserPoint,
  BrowserState,
} from "@farstep/contract/Browser";
import { Invalid } from "@farstep/contract/Errors";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Box from "./Box.ts";

/**
 * The Thread's side of the workspace browser (workspace/browser/browserd.mjs).
 * It talks to the browser server on its port and never starts the container:
 * a stopped workspace reads as a browser that is not running.
 */

const NOT_RUNNING = "The browser runs in this chat's workspace, which is not running now.";
const NOT_OPEN = "The agent has not opened the browser yet.";

export const offline = (reason: string): BrowserState => ({
  running: false,
  controller: "agent",
  url: "",
  title: "",
  width: 1280,
  height: 800,
  reason,
});

const Wire = BrowserState.mapFields((fields) => ({
  ...fields,
  reason: Schema.optional(Schema.String),
}));

const call = (
  box: Cloudflare.ContainerClient,
  request: HttpClientRequest.HttpClientRequest,
  wait: `${number} seconds`,
) =>
  Effect.gen(function* () {
    if (!(yield* box.running)) return Option.none<HttpClientResponse.HttpClientResponse>();

    const port = yield* box.getTcpPort(BROWSER_PORT);

    // A port waits until something listens: without the timeout, a browser that
    // was never started would hold the call open.
    return Option.some(yield* port.fetch(request).pipe(Effect.timeout(wait)));
  }).pipe(Effect.catch(() => Effect.succeed(Option.none<HttpClientResponse.HttpClientResponse>())));

const stateOf = (response: Option.Option<HttpClientResponse.HttpClientResponse>, idle: string) =>
  Option.match(response, {
    onNone: () => Effect.succeed(offline(idle)),
    onSome: (ok) =>
      ok.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Wire)),
        Effect.map((wire): BrowserState => ({
          ...wire,
          reason: wire.running ? "" : NOT_OPEN,
        })),
        Effect.orElseSucceed(() => offline(NOT_OPEN)),
      ),
  });

const URL_BASE = "http://browser";

export const state = (box: Cloudflare.ContainerClient) =>
  Effect.gen(function* () {
    if (!(yield* box.running.pipe(Effect.orElseSucceed(() => false)))) return offline(NOT_RUNNING);

    return yield* stateOf(
      yield* call(box, HttpClientRequest.get(`${URL_BASE}/state`), "3 seconds"),
      NOT_OPEN,
    );
  });

/** Launch Chromium in a running workspace, as the agent's first `browser` command does. */
export const start = (box: Cloudflare.ContainerClient) =>
  Effect.gen(function* () {
    if (!(yield* box.running.pipe(Effect.orElseSucceed(() => false))))
      return offline(`${NOT_RUNNING} Send a message to start it.`);

    yield* Box.sh(box, "browser start").pipe(Effect.ignore);

    return yield* state(box);
  });

/** Base64 of bytes, in pieces small enough for `String.fromCharCode`. */
const base64 = (bytes: Uint8Array) => {
  let binary = "";

  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));

  return btoa(binary);
};

const header = (response: HttpClientResponse.HttpClientResponse, name: string) => {
  const value = response.headers[name] ?? "";

  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const frame = (box: Cloudflare.ContainerClient, after: number) =>
  Effect.gen(function* () {
    const response = yield* call(
      box,
      HttpClientRequest.get(`${URL_BASE}/frame?after=${Math.max(0, Math.floor(after))}`),
      "5 seconds",
    );

    if (Option.isNone(response) || response.value.status !== 200) return null;

    const bytes = yield* response.value.arrayBuffer.pipe(Effect.orElseSucceed(() => null));

    if (bytes === null) return null;

    const controller = Schema.decodeUnknownOption(BrowserController)(
      response.value.headers["x-controller"],
    );

    return {
      seq: Number(response.value.headers["x-seq"] ?? 0),
      jpeg: base64(new Uint8Array(bytes)),
      url: header(response.value, "x-url"),
      title: header(response.value, "x-title"),
      controller: Option.getOrElse(controller, () => "agent" as const),
    } satisfies BrowserFrame;
  });

export const control = (box: Cloudflare.ContainerClient, controller: BrowserController) =>
  Effect.gen(function* () {
    const response = yield* call(
      box,
      HttpClientRequest.post(`${URL_BASE}/control`).pipe(
        HttpClientRequest.bodyText(JSON.stringify({ controller }), "application/json"),
      ),
      "3 seconds",
    );

    return yield* stateOf(response, NOT_OPEN);
  });

/** The person's input, in the browser server's shape (`kind` for `_tag`). */
export const input = (box: Cloudflare.ContainerClient, event: BrowserInput) =>
  Effect.gen(function* () {
    const { _tag, ...fields } = event;

    const response = yield* call(
      box,
      HttpClientRequest.post(`${URL_BASE}/input`).pipe(
        HttpClientRequest.bodyText(JSON.stringify({ kind: _tag, ...fields }), "application/json"),
      ),
      "5 seconds",
    );

    return Option.isSome(response) && response.value.status === 200;
  });

/** The element at a point of the page; null when nothing is there. */
const elementAt = (box: Cloudflare.ContainerClient, at: BrowserPoint) =>
  Effect.gen(function* () {
    const response = yield* call(
      box,
      HttpClientRequest.post(`${URL_BASE}/element`).pipe(
        HttpClientRequest.bodyText(JSON.stringify(at), "application/json"),
      ),
      "8 seconds",
    );

    if (Option.isNone(response))
      return yield* new Invalid({ message: "The browser does not answer. Try again." });

    // A browser server that started before the last update of Farstep does not know this path.
    if (response.value.status === 404)
      return yield* new Invalid({
        message: "This browser started before the last update. Comments work when it starts again.",
      });

    if (response.value.status !== 200)
      return yield* new Invalid({ message: "The page did not say what is there. Try again." });

    return yield* response.value.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.NullOr(BrowserElement))),
      Effect.mapError(
        () => new Invalid({ message: "The page did not say what is there. Try again." }),
      ),
    );
  });

export const stateAt = (box: Cloudflare.ContainerClient, at: BrowserPoint) =>
  Effect.gen(function* () {
    const element = yield* elementAt(box, at);

    return { ...(yield* state(box)), element };
  });
