import { McpConnectionId } from "@farstep/contract/Ids";
import type { McpConnection, ProjectSharing } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import * as Crypto from "./Crypto.ts";
import { entriesOf, reach, refusedTool, upstreamOf, withOwn } from "./McpGateway.ts";
import * as McpConnections from "./McpConnections.ts";

const connection = (id: string, name: string): McpConnection => ({
  id: McpConnectionId.make(id),
  name,
  url: `https://${id}.example/mcp`,
  status: "active",
  auth: "token",
  tools: ["read", "write"],
});

const entry = (id: string, tools: ReadonlyArray<string> | null, userId?: string) => ({
  connectionId: McpConnectionId.make(id),
  tools,
  userId,
});

const sharing: ProjectSharing = {
  access: "members",
  members: ["ana"],
  sharedBy: "ana",
  replies: "auto",
};

const call = (name: string) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } });

describe("a project's gateway", () => {
  it("lets through what it lists, under the project's own name", () => {
    const found = reach(
      [{ ...entry("a", ["read"]), name: "old-name" }, entry("gone", null)],
      [connection("a", "sentry"), connection("b", "figma")],
    );

    expect(found.map((item) => [item.connection.name, item.connection.tools])).toEqual([
      ["old-name", ["read"]],
    ]);
  });

  it("keeps the selected spelling and tools when another member uses the same name", () => {
    const found = reach(
      [entry("a", ["read"], "ana"), entry("b", null, "ben")],
      [connection("a", "Lore News"), connection("b", "lore-news")],
    );

    expect(found.map((item) => [item.server, item.connection.name, item.connection.tools])).toEqual(
      [["Lore-News", "Lore News", ["read"]]],
    );
  });

  it("drops the connections of someone who left a shared project", () => {
    const servers = [entry("a", null, "ana"), entry("b", null, "ben"), entry("c", null)];

    expect(entriesOf({ servers }, sharing).map((item) => item.connectionId)).toEqual(["a"]);
  });

  it("changes only the caller's part in a shared project", () => {
    const next = withOwn(
      { servers: [entry("a", null, "ana"), entry("b", null, "ben")] },
      [entry("b2", ["read"]), entry("a", ["write"], "ana")],
      "ben",
    );

    expect(next.servers).toEqual([entry("a", null, "ana"), entry("b2", ["read"], "ben")]);
  });

  it("refuses a call to a tool that is off, alone or in a batch", () => {
    expect(refusedTool(["read"], call("write"))).toBe("write");
    expect(refusedTool(["read"], `[${call("read")},${call("write")}]`)).toBe("write");
    expect(refusedTool(["read"], call("read"))).toBeNull();
    expect(refusedTool(["read"], '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).toBeNull();
    expect(refusedTool(null, call("write"))).toBeNull();
  });
});

it("calls a server at its whole saved address", () => {
  const saved = "https://host.example/mcp?project_ref=x&read_only=true";

  expect(upstreamOf(saved, []).href).toBe(saved);
  expect(upstreamOf(saved, ["more"]).href).toBe(
    "https://host.example/mcp/more?project_ref=x&read_only=true",
  );
});

/** The storage of one Durable Object: raw values, and typed ones as JSON. */
const store = () => {
  const rows = new Map<string, string>();

  const kv: Parameters<typeof McpConnections.make>[0]["kv"] = {
    get: (schema, key) =>
      Effect.sync(() => {
        const raw = rows.get(key);

        return raw === undefined
          ? Option.none()
          : Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw);
      }),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => void rows.set(key, raw)),
        Effect.orDie,
      ),
    list: () => Effect.succeed([]),
    remove: (key) => Effect.sync(() => void rows.delete(key)),
    // SAFETY: the connections use only these two calls of the raw storage.
    state: {
      storage: {
        get: (key: string) => Effect.sync(() => rows.get(key)),
        put: (key: string, raw: string) => Effect.sync(() => void rows.set(key, raw)),
      },
    } as never,
  };

  return { rows, kv };
};

const dataKey = () => Redacted.make("ab".repeat(32));

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // SAFETY: the runtime context is only for the Durable Object's own calls.
  Effect.runPromise(effect as Effect.Effect<A, E>);

describe("a project that hands its connections over", () => {
  it("moves the sign-in, keeps both of two with one name, and may repeat", async () => {
    const project = store();
    const person = store();
    const owner = await run(McpConnections.make({ kv: person.kv, dataKey }));

    for (const id of ["a", "b"])
      project.rows.set(
        `mcptoken:${id}`,
        JSON.stringify({ sealed: await run(Crypto.encrypt(dataKey(), `token-${id}`)) }),
      );

    const packed = await Promise.all(
      ["a", "b"].map((id) => run(McpConnections.pack(project.kv, connection(id, "sentry")))),
    );

    for (const handover of [...packed, ...packed]) await run(owner.adopt(handover));

    expect((await run(owner.list)).map((item) => item.name)).toEqual(["sentry", "sentry-2"]);
    expect(await run(owner.target("a"))).toMatchObject({ token: "token-a" });
    expect(await run(owner.target("b"))).toMatchObject({ token: "token-b" });
    expect(project.rows.size).toBe(2);

    await run(McpConnections.unpack(project.kv, "a"));

    expect([...project.rows.keys()]).toEqual(["mcptoken:b"]);
  });
});
