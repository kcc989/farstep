import { type EventDraft, MCP_EVENT, McpSource, mcpKey } from "@farstep/contract/Automation";
import type { McpConnectionId } from "@farstep/contract/Ids";
import {
  type McpEventField,
  McpEventSubscription,
  type McpEventType,
} from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { sha256Hex } from "./Crypto.ts";
import type * as Kv from "./Kv.ts";
import * as Client from "./McpClient.ts";

/**
 * Subscriptions to the events of MCP servers (the Events extension, SEP-3415). An automation that
 * listens to such an event needs its subscription, and automations with the same source share one.
 * What the server reports becomes an event of the project, and `Automations` does the rest.
 *
 * The client owns all state: the cursor, the webhook's secret and the time of the next poll or
 * refresh. Webhook when the server offers it and can reach this deployment, else poll. Push needs
 * a connection that is always open, which would keep the Durable Object in memory all the time.
 */

/** Servers POST to `{PATH}{projectId}/{subscriptionId}`. */
export const PATH = "/mcp/events/";

const Webhook = Schema.Struct({
  url: Schema.String,
  /** Standard Webhooks secret (`whsec_...`). */
  secret: Schema.String,
});

const Stored = Schema.Struct({
  id: Schema.String,
  source: McpSource,
  /** The event's schema: some arguments may have to go in headers too. */
  inputSchema: Schema.NullOr(Schema.JsonObject),
  cursor: Schema.NullOr(Schema.String),
  /** Null: poll. */
  webhook: Schema.NullOr(Webhook),
  /** Why the last poll or refresh failed. */
  error: Schema.NullOr(Schema.String),
  /** When the server skipped events, until the next one comes. */
  gapAt: Schema.NullOr(Schema.Number),
});

type Stored = typeof Stored.Type;

/** A subscription from before automations had MCP events. */
const Before = Schema.Struct({
  subscription: McpEventSubscription,
  cursor: Schema.NullOr(Schema.String),
  secret: Schema.NullOr(Schema.String),
  webhookUrl: Schema.NullOr(Schema.String),
});

const MIN_POLL_MS = 30_000;
const MAX_POLL_MS = 60 * 60_000;
const DEFAULT_POLL_MS = 60_000;
const RETRY_MS = 5 * 60_000;
const REFRESH_EARLY_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** Pages of a poll in one run, so that a server cannot hold the project. */
const POLL_PAGES = 5;

const TEXT_LIMIT = 20_000;

export class McpEventsError extends Schema.TaggedError<McpEventsError>()("McpEventsError", {
  message: Schema.String,
}) {}

const fail = (message: string) => new McpEventsError({ message });

const newId = () => `sub_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

const clampPoll = (ms: number | undefined) =>
  Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, ms ?? DEFAULT_POLL_MS));

/** When to subscribe again: before the grant ends, and once a day when it has no end. */
const refreshIn = (refreshBefore: string | null) => {
  const left = refreshBefore === null ? DAY_MS : Date.parse(refreshBefore) - Date.now();

  return Math.min(DAY_MS, Math.max(60_000, (left || 0) - REFRESH_EARLY_MS));
};

const Json = Schema.JsonObject;

const jsonOf = (text: string): Client.JsonObject =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(Json))(text), () => ({}));

export interface Host<R> {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  /** A signed client for a connection that this project may use. */
  readonly signed: (id: McpConnectionId) => Effect.Effect<Client.Server, McpEventsError, R>;
  /** Whether the project may still use a connection. */
  readonly allowed: (id: McpConnectionId) => Effect.Effect<boolean, never, R>;
  /** Where a server can POST the events of a subscription; null when no address is known. */
  readonly address: (subscriptionId: string) => Effect.Effect<string | null, never, R>;
  /** Run `tick(subscriptionId)` after a delay, in place of the one that waits. */
  readonly schedule: (subscriptionId: string, afterMs: number) => Effect.Effect<void, never, R>;
  readonly cancel: (subscriptionId: string) => Effect.Effect<void, never, R>;
  /** Tell the project. The same event twice is one event. */
  readonly emit: (event: EventDraft) => Effect.Effect<void, never, R>;
}

/** Constant-time comparison of two strings. */
const sameText = (left: string, right: string) => {
  if (left.length !== right.length) return false;

  let diff = 0;

  for (let index = 0; index < left.length; index++)
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);

  return diff === 0;
};

/** Verify a Standard Webhooks signature. */
export const verify = (
  secret: string,
  headers: { readonly id: string; readonly timestamp: string; readonly signature: string },
  body: string,
) =>
  Effect.gen(function* () {
    const seconds = Number(headers.timestamp);

    if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;

    const keyBytes = Result.getOrElse(
      Base64.decode(secret.replace(/^whsec_/, "")),
      () => new Uint8Array(),
    );

    if (keyBytes.length === 0) return false;

    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        new Uint8Array(keyBytes),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    );

    const mac = yield* Effect.promise(() =>
      crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${headers.id}.${headers.timestamp}.${body}`),
      ),
    );

    const expected = `v1,${Base64.encode(new Uint8Array(mac))}`;

    return headers.signature.split(" ").some((part) => sameText(part, expected));
  });

/** What the event is about in a few words, from the usual names for that. */
const subjectOf = (data: Client.JsonObject) => {
  const found = ["title", "subject", "summary", "name"]
    .map((name) => data[name])
    .find((value) => Predicate.isString(value) && value.trim() !== "");

  return Predicate.isString(found) ? found.replace(/\s+/g, " ").trim().slice(0, 80) : null;
};

const Property = Schema.Struct({
  type: Schema.optionalKey(Schema.Json),
  description: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(Schema.Array(Schema.Json)),
});

/** The top-level arguments of a schema, for a form. */
export const fieldsOf = (inputSchema: Client.JsonObject): ReadonlyArray<McpEventField> => {
  const properties = Option.getOrElse(
    Schema.decodeUnknownOption(Json)(inputSchema["properties"]),
    (): Client.JsonObject => ({}),
  );

  const { required } = inputSchema;

  return Object.entries(properties).map(([name, property]): McpEventField => {
    const { type, description, title, ...rest } = Option.getOrElse(
      Schema.decodeUnknownOption(Property)(property),
      (): typeof Property.Type => ({}),
    );

    const words = rest.enum?.every(Predicate.isString) === true ? rest.enum : null;

    const base = {
      name,
      about: (description ?? title ?? "").slice(0, 300),
      required: Array.isArray(required) && required.includes(name),
    };

    if (words !== null) return { ...base, kind: "text", options: words.map(String) };

    switch (type) {
      case "string":
        return { ...base, kind: "text", options: [] };

      case "number":
      case "integer":
        return { ...base, kind: "number", options: [] };

      case "boolean":
        return { ...base, kind: "boolean", options: ["true", "false"] };

      default:
        return { ...base, kind: "json", options: [] };
    }
  });
};

const prefix = "mcpevent:";

const key = (id: string) => `${prefix}${id}`;

const typesOf = (connection: Client.Connection) =>
  Client.offers(connection, Client.EVENTS) ? Client.listEvents(connection) : Effect.succeed([]);

export const make = <R>(host: Host<R>) => {
  const { kv } = host;

  const connected = <A, E extends { readonly message: string }, R2>(
    id: McpConnectionId,
    use: (connection: Client.Connection) => Effect.Effect<A, E, R2>,
  ) =>
    Effect.flatMap(host.signed(id), (server) => Client.using(server, use)).pipe(
      Effect.mapError((cause) => fail(cause.message)),
    );

  const all = kv.list(Stored, prefix).pipe(Effect.map((rows) => rows.map(([, stored]) => stored)));

  const save = (stored: Stored) => kv.put(Stored, key(stored.id), stored);

  /** Change a subscription as it is now: events can come in while a request to the server runs. */
  const change = (id: string, over: Partial<Stored>) =>
    Effect.gen(function* () {
      const now = yield* kv.get(Stored, key(id));

      if (Option.isSome(now)) yield* save({ ...now.value, ...over });
    });

  const callOf = ({ source, inputSchema }: Stored): Client.EventCall => ({
    name: source.event,
    args: jsonOf(source.argumentsJson),
    inputSchema: inputSchema ?? undefined,
  });

  /** Tell the project of one event. The id is hashed, because the server chooses its length. */
  const deliver = ({ id, source }: Stored, event: Client.EventOccurrence) =>
    Effect.gen(function* () {
      const subject = subjectOf(event.data);

      yield* host.emit({
        name: MCP_EVENT,
        key: yield* sha256Hex(`${id}:${event.eventId}`),
        title: `${source.server}: ${source.event}${subject === null ? "" : `, ${subject}`}`,
        text: JSON.stringify(event.data, null, 2).slice(0, TEXT_LIMIT),
        url: null,
        threadId: null,
        facts: { server: source.server, event: source.event, time: event.timestamp.slice(0, 40) },
        source: mcpKey(source),
      });
    });

  /** The event types of a connection that Farstep can listen to. */
  const list = (connectionId: McpConnectionId) =>
    connected(connectionId, typesOf).pipe(
      Effect.map((types) =>
        types
          .filter(({ delivery }) => delivery.some((mode) => mode !== "push"))
          .map((event): McpEventType => ({
            name: event.name,
            title: event.title ?? null,
            description: event.description ?? "",
            delivery: event.delivery,
            inputSchema: JSON.stringify(event.inputSchema ?? { type: "object" }),
            fields: fieldsOf(event.inputSchema ?? {}),
          })),
      ),
    );

  /** Subscribe, or subscribe again before the grant ends: for the server it is the same call. */
  const register = (connection: Client.Connection, stored: Stored, webhook: typeof Webhook.Type) =>
    Effect.gen(function* () {
      const granted = yield* Client.subscribeWebhook(
        connection,
        callOf(stored),
        stored.cursor,
        DAY_MS,
        webhook,
      );

      const failed = granted.deliveryStatus?.lastError ?? null;
      const cursor = granted.cursor ?? null;

      yield* change(stored.id, {
        cursor,
        error: failed === null ? null : `The server could not deliver its events (${failed}).`,
        gapAt:
          granted.truncated === true && cursor !== null && stored.cursor !== null
            ? Date.now()
            : stored.gapAt,
      });
      yield* host.schedule(stored.id, refreshIn(granted.refreshBefore));
    });

  /** A null cursor asks for no events, only for the point to start from. */
  const startPoll = (connection: Client.Connection, stored: Stored) =>
    Effect.gen(function* () {
      const first = yield* Client.pollEvents(connection, callOf(stored), null, DAY_MS);

      yield* save({ ...stored, cursor: first.cursor ?? null });
      yield* host.schedule(stored.id, clampPoll(first.nextPollMs));
    });

  const subscribe = (source: McpSource) =>
    connected(source.connectionId, (connection) =>
      Effect.gen(function* () {
        const type = (yield* typesOf(connection)).find((item) => item.name === source.event);

        if (type === undefined)
          return yield* fail(`${source.server} has no event named ${source.event}.`);

        const polls = type.delivery.includes("poll");
        const id = newId();
        const url = type.delivery.includes("webhook") ? yield* host.address(id) : null;

        const stored: Stored = {
          id,
          source,
          inputSchema: type.inputSchema ?? null,
          cursor: null,
          webhook: null,
          error: null,
          gapAt: null,
        };

        if (url !== null) {
          const secret = `whsec_${Base64.encode(crypto.getRandomValues(new Uint8Array(32)))}`;
          const webhook = { url, secret };

          // Saved first: the server checks the address while the request still runs.
          yield* save({ ...stored, webhook });

          const done = yield* register(connection, stored, webhook).pipe(Effect.result);

          if (Result.isSuccess(done)) return;

          yield* kv.remove(key(id));

          // A server refuses webhooks without a sign-in, or when it cannot reach the address.
          if (!polls) return yield* fail(done.failure.message);
        }

        if (!polls)
          return yield* fail(
            type.delivery.includes("webhook")
              ? "The server must reach this deployment to send this event, and its address is not known yet. Open Project settings once, then try again."
              : `${source.event} needs a connection that stays open, which Farstep does not support.`,
          );

        yield* startPoll(connection, stored);
      }),
    );

  /** Listen to a source, if nothing does yet. A string is why it is not possible. */
  const listen = (source: McpSource) =>
    Effect.gen(function* () {
      const wanted = mcpKey(source);

      if ((yield* all).some((stored) => mcpKey(stored.source) === wanted)) return null;

      const done = yield* subscribe(source).pipe(Effect.result);

      return Result.isFailure(done) ? done.failure.message : null;
    });

  /** End the subscriptions that no source here needs. */
  const keep = (sources: ReadonlyArray<McpSource>) =>
    Effect.gen(function* () {
      const wanted = new Set(sources.map(mcpKey));

      for (const stored of yield* all) {
        const { id, source, webhook } = stored;

        if (wanted.has(mcpKey(source))) continue;

        yield* kv.remove(key(id));
        yield* host.cancel(id);

        // Only good manners: without a refresh the server forgets it.
        if (webhook !== null)
          yield* connected(source.connectionId, (connection) =>
            Client.unsubscribeWebhook(connection, callOf(stored), webhook.url),
          ).pipe(Effect.ignore);
      }
    });

  /** What stops the events of each source now, by `mcpKey`. */
  const problems = all.pipe(
    Effect.map(
      (rows) =>
        new Map(
          rows.flatMap(({ source, error, gapAt }): ReadonlyArray<readonly [string, string]> => {
            const problem =
              error ??
              (gapAt === null
                ? null
                : `The server skipped some events before ${new Date(gapAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`);

            return problem === null ? [] : [[mcpKey(source), problem]];
          }),
        ),
    ),
  );

  /** Read the new events, a few pages at most. Gives the wait until the next poll. */
  const poll = (connection: Client.Connection, stored: Stored) =>
    Effect.gen(function* () {
      let { cursor } = stored;
      let wait = DEFAULT_POLL_MS;

      for (let page = 0; page < POLL_PAGES; page++) {
        const polled = yield* Client.pollEvents(connection, callOf(stored), cursor, DAY_MS);
        const next = polled.cursor ?? null;
        const gap = polled.truncated === true && cursor !== null && next !== null;

        for (const event of polled.events) yield* deliver(stored, event);

        // After the events: a run that stops before this reads them again.
        cursor = next;
        yield* change(stored.id, {
          cursor,
          error: null,
          ...(gap ? { gapAt: Date.now() } : polled.events.length > 0 ? { gapAt: null } : {}),
        });
        wait = clampPoll(polled.nextPollMs);

        if (polled.hasMore !== true) break;
      }

      return wait;
    });

  /** A timer rang: poll, or subscribe again. */
  const tick = (id: string) =>
    Effect.gen(function* () {
      const found = yield* kv.get(Stored, key(id));

      if (Option.isNone(found)) return;

      const stored = found.value;

      // First, so that a run that stops in the middle is not the last one.
      yield* host.schedule(id, RETRY_MS);

      const done = yield* connected(stored.source.connectionId, (connection) => {
        const go =
          stored.webhook === null
            ? Effect.flatMap(poll(connection, stored), (wait) => host.schedule(id, wait))
            : register(connection, stored, stored.webhook);

        return go.pipe(
          // The event may have changed: the next try has its schema as it is now.
          Effect.tapError(() =>
            Effect.gen(function* () {
              const type = (yield* typesOf(connection)).find(
                (item) => item.name === stored.source.event,
              );

              if (type !== undefined) yield* change(id, { inputSchema: type.inputSchema ?? null });
            }).pipe(Effect.ignore),
          ),
        );
      }).pipe(Effect.result);

      if (Result.isFailure(done)) yield* change(id, { error: done.failure.message.slice(0, 300) });
    });

  /**
   * A POST to a subscription's address: an event, or word about the subscription itself. Gives
   * the HTTP answer. Not 2xx makes the server try again, except 410.
   */
  const webhook = (
    id: string,
    headers: { readonly id: string; readonly timestamp: string; readonly signature: string },
    body: string,
  ) =>
    Effect.gen(function* () {
      const found = yield* kv.get(Stored, key(id));

      if (Option.isNone(found) || found.value.webhook === null) return { status: 410, body: "" };

      const stored = found.value;

      if (!(yield* verify(found.value.webhook.secret, headers, body)))
        return { status: 401, body: "" };

      if (!(yield* host.allowed(stored.source.connectionId))) return { status: 410, body: "" };

      const parsed = jsonOf(body);
      const done = { status: 200, body: "" };

      switch (parsed["type"]) {
        case undefined: {
          const event = Schema.decodeUnknownOption(Client.EventOccurrence)(parsed);

          if (Option.isNone(event)) return { status: 400, body: "" };

          yield* deliver(stored, event.value);
          yield* change(id, { cursor: event.value.cursor ?? null, gapAt: null });

          return done;
        }

        case "verification":
          return {
            status: 200,
            body: JSON.stringify({ challenge: String(parsed["challenge"] ?? "") }),
          };

        case "gap": {
          const cursor = Predicate.isString(parsed["cursor"]) ? parsed["cursor"] : null;

          yield* change(id, { cursor, gapAt: Date.now() });

          return done;
        }

        case "terminated":
          // The next refresh subscribes anew, or says why the server does not permit it.
          yield* change(id, { error: "The server ended this subscription.", cursor: null });
          yield* host.schedule(id, RETRY_MS);

          return done;

        default:
          return done;
      }
    });

  /**
   * After a restore, which leaves no timers: listen again, from now on. `elsewhere`: the Farstep that
   * made the backup still uses these subscriptions, so they are forgotten here and not ended.
   */
  const restored = (elsewhere: boolean) =>
    Effect.gen(function* () {
      for (const { id } of yield* all) {
        if (elsewhere) {
          yield* kv.remove(key(id));
          continue;
        }

        yield* change(id, { cursor: null });
        // Not at once: a server can check the address, which is closed until the restore ends.
        yield* host.schedule(id, DEFAULT_POLL_MS);
      }
    });

  /** Take over the subscriptions from before, with their timers and addresses. */
  const adopt = Effect.gen(function* () {
    const known = new Set((yield* all).map(({ source }) => mcpKey(source)));
    const before = (yield* kv.list(Before, "mcpsub:")).map(([, row]) => row);

    for (const { subscription, cursor, secret, webhookUrl } of before) {
      const { id, connectionId, server, event, argumentsJson } = subscription;
      const source = { connectionId, server, event, argumentsJson };

      if (known.has(mcpKey(source))) continue;

      known.add(mcpKey(source));
      yield* save({
        id,
        source,
        inputSchema: null,
        cursor,
        webhook: secret === null || webhookUrl === null ? null : { url: webhookUrl, secret },
        error: subscription.error,
        gapAt: null,
      });
    }

    return before.map((row) => row.subscription);
  });

  return { list, listen, keep, problems, tick, webhook, restored, adopt };
};
