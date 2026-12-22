import type {
  ArtifactTool,
  ArtifactToolGrant,
  ArtifactToolReply,
  ArtifactToolState,
} from "@farstep/contract/Artifact";
import {
  type EffectiveControls,
  decide,
  mcpToolKey,
  ruleFor,
  serverOn,
} from "@farstep/contract/Controls";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Kv from "./Kv.ts";
import * as Mcp from "./Mcp.ts";
import * as Modern from "./McpModern.ts";

/**
 * MCP tool calls from an artifact's page. Page code is written by a model and
 * can carry text from anywhere, and it runs each time the owner opens the
 * page, so a page gets less than an agent, never more:
 *
 * 1. A page can call only the tools its latest version declares.
 * 2. The project's controls apply as they do to an agent: a tool or server
 *    that is denied or off is refused.
 * 3. The owner allows each tool for each page, once or from then on. No
 *    permission mode skips this, and a read-only tool is asked about too:
 *    what it reads becomes visible to code the owner has not read.
 * 4. A new version is new code: it keeps "always" for read-only tools only.
 *
 * The page never holds a token: the call runs here, in the Project object,
 * which is the component that holds the project's MCP tokens.
 */

const Grants = Schema.Array(Schema.Struct({ name: Schema.String, readOnly: Schema.Boolean }));

type Grants = typeof Grants.Type;

const grantsKey = (id: string) => `artg:${id}`;

const nameOf = (tool: ArtifactTool) => `${tool.server}/${tool.tool}`;

/** The most characters of a result a page gets. */
const RESULT_LIMIT = 1_000_000;

const LIST_TTL = 60_000;

const ReadOnly = Schema.Struct({
  annotations: Schema.Struct({ readOnlyHint: Schema.Literal(true) }),
});

/** What the gate says about one call, before any request to the server. */
export type Verdict =
  | { readonly kind: "run"; readonly save: boolean }
  | { readonly kind: "ask" }
  | { readonly kind: "refused"; readonly message: string };

const refused = (message: string): Verdict => ({ kind: "refused", message });

/**
 * The gate for one call. `connected`: the project has a working connection of
 * that name. `allowed`: the owner allowed the tool for this page before.
 */
export const verdictOf = (input: {
  readonly declared: ReadonlyArray<ArtifactTool>;
  readonly call: ArtifactTool;
  readonly connected: boolean;
  readonly controls: EffectiveControls;
  readonly readOnly: boolean;
  readonly allowed: boolean;
  readonly grant: ArtifactToolGrant;
}): Verdict => {
  const { call, controls } = input;

  if (!input.declared.some((tool) => tool.server === call.server && tool.tool === call.tool))
    return refused(
      `This page did not declare ${nameOf(call)}. A page can call only the tools in its tools attribute.`,
    );

  if (!input.connected)
    return refused(`The project has no working MCP connection named ${call.server}.`);

  if (
    !serverOn(controls, call.server) ||
    decide(controls, mcpToolKey(call.server, call.tool), input.readOnly) === "deny"
  )
    return refused(`${nameOf(call)} is turned off by the owner's controls.`);

  if (input.allowed) return { kind: "run", save: false };

  if (input.grant === "none") return { kind: "ask" };

  return { kind: "run", save: input.grant === "always" };
};

export interface Connection {
  readonly id: string;
  readonly name: string;
  readonly status: string;
}

export interface Host<R> {
  readonly kv: Effect.Success<typeof Kv.make>;
  readonly connections: Effect.Effect<ReadonlyArray<Connection>, never, R>;
  /** A client to one connection, signed with its token. */
  readonly signed: (
    id: string,
  ) => Effect.Effect<{ readonly server: Modern.Server }, { readonly message: string }, R>;
  /** Settings and project controls added up: what every thread of the project starts from. */
  readonly controls: Effect.Effect<EffectiveControls, never, R>;
}

/** One server's tools, in the shape its protocol's client wants back. */
type Listed =
  | { readonly modern: true; readonly tools: ReadonlyArray<Modern.Tool> }
  | { readonly modern: false; readonly tools: ReadonlyArray<Mcp.McpTool> };

const reply = (status: ArtifactToolReply["status"], message: string, resultJson = "") => ({
  status,
  message,
  resultJson,
});

/** The legacy client speaks to the gateway's address: send it to the server itself. */
const fetcherOf = (server: Modern.Server): Mcp.GatewayFetcher => ({
  fetch: (request) => server.client.execute(HttpClientRequest.setUrl(request, server.url)),
});

export const make = <R>(host: Host<R>) => {
  const { kv } = host;

  /** Tool lists per connection id, for a minute. */
  const lists = new Map<string, { readonly at: number; readonly value: Listed }>();

  const grants = (id: string) =>
    kv.get(Grants, grantsKey(id)).pipe(Effect.map(Option.getOrElse((): Grants => [])));

  const active = (server: string) =>
    host.connections.pipe(
      Effect.map(
        (all) => all.find((item) => item.name === server && item.status === "active") ?? null,
      ),
    );

  const listed = (connection: Connection, server: Modern.Server) =>
    Effect.gen(function* () {
      const cached = lists.get(connection.id);

      if (cached !== undefined && Date.now() - cached.at < LIST_TTL) return cached.value;

      const value: Listed =
        (yield* Modern.discover(server)) === null
          ? { modern: false, tools: yield* Mcp.listTools(fetcherOf(server), connection.name) }
          : { modern: true, tools: yield* Modern.listTools(server) };

      lists.set(connection.id, { at: Date.now(), value });

      return value;
    });

  /** Whether the owner's page may call the tool, then the call. Never fails: a refusal is an answer. */
  const call = (
    artifactId: string,
    declared: ReadonlyArray<ArtifactTool>,
    wanted: ArtifactTool,
    args: Schema.JsonObject,
    grant: ArtifactToolGrant,
  ) =>
    Effect.gen(function* () {
      const connection = yield* active(wanted.server);
      const controls = yield* host.controls;
      const held = yield* grants(artifactId);

      const gate = (readOnly: boolean) =>
        verdictOf({
          declared,
          call: wanted,
          connected: connection !== null,
          controls,
          readOnly,
          allowed: held.some((item) => item.name === nameOf(wanted)),
          grant,
        });

      // Refusals that need no request to the server come first.
      const early = gate(true);

      if (early.kind === "refused" || connection === null) {
        return reply("refused", early.kind === "refused" ? early.message : "Not connected.");
      }

      const { server } = yield* host.signed(connection.id);
      const list = yield* listed(connection, server);
      const tool = list.tools.find((item) => item.name === wanted.tool);

      if (tool === undefined)
        return reply("refused", `${wanted.server} has no tool named ${wanted.tool}.`);

      const readOnly = Option.isSome(Schema.decodeUnknownOption(ReadOnly)(tool));
      const verdict = gate(readOnly);

      if (verdict.kind === "refused") return reply("refused", verdict.message);

      if (verdict.kind === "ask") return reply("ask", "The owner has not allowed this tool yet.");

      if (verdict.save)
        yield* kv.put(Grants, grantsKey(artifactId), [...held, { name: nameOf(wanted), readOnly }]);

      let result: Schema.JsonObject;

      if (list.modern) {
        const found = list.tools.find((item) => item.name === wanted.tool);

        if (found === undefined) return reply("refused", "The tool is gone.");

        const outcome = yield* Modern.callTool(server, found, args);

        if (outcome.kind !== "complete")
          return reply(
            "refused",
            `${nameOf(wanted)} needs ${outcome.kind === "task" ? "a long-running task" : "more input from the owner"}, which a page cannot give. Ask the agent in a chat to run it.`,
          );

        result = outcome.result;
      } else {
        const found = list.tools.find((item) => item.name === wanted.tool);

        if (found === undefined) return reply("refused", "The tool is gone.");

        result = yield* Mcp.callToolRaw(fetcherOf(server), connection.name, found, args);
      }

      const resultJson = JSON.stringify(result);

      return resultJson.length > RESULT_LIMIT
        ? reply("refused", `The result is longer than ${RESULT_LIMIT} characters. Ask for less.`)
        : reply("done", "", resultJson);
    }).pipe(
      Effect.timeout("60 seconds"),
      Effect.catch((cause) =>
        Effect.succeed(
          reply(
            "refused",
            `${nameOf(wanted)} failed: ${"message" in cause ? String(cause.message) : "it took too long"}`,
          ),
        ),
      ),
    );

  /** The declared tools as the owner sees them. No request to any server. */
  const states = (artifactId: string, declared: ReadonlyArray<ArtifactTool>) =>
    Effect.gen(function* () {
      const connections = yield* host.connections;
      const controls = yield* host.controls;
      const held = yield* grants(artifactId);

      return declared.map((tool): ArtifactToolState => {
        const connected = connections.some(
          (item) => item.name === tool.server && item.status === "active",
        );

        const off =
          !serverOn(controls, tool.server) ||
          ruleFor(controls, mcpToolKey(tool.server, tool.tool)) === "deny";

        return {
          server: tool.server,
          tool: tool.tool,
          state: !connected ? "missing" : off ? "off" : "ready",
          allowed: held.some((item) => item.name === nameOf(tool)),
        };
      });
    });

  /** The owner takes back "always" for one tool. */
  const forget = (artifactId: string, tool: ArtifactTool) =>
    Effect.gen(function* () {
      const held = yield* grants(artifactId);

      yield* kv.put(
        Grants,
        grantsKey(artifactId),
        held.filter((item) => item.name !== nameOf(tool)),
      );
    });

  /** A new version was saved: only read-only tools that it still declares stay allowed. */
  const prune = (artifactId: string, declared: ReadonlyArray<ArtifactTool>) =>
    Effect.gen(function* () {
      const held = yield* grants(artifactId);

      const kept = held.filter(
        (item) => item.readOnly && declared.some((tool) => nameOf(tool) === item.name),
      );

      if (kept.length !== held.length) yield* kv.put(Grants, grantsKey(artifactId), kept);
    });

  const clear = (artifactId: string) => kv.remove(grantsKey(artifactId));

  return { call, states, forget, prune, clear };
};
