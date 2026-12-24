import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vitest";
import type * as Mcp from "./Mcp.ts";
import * as McpBridge from "./McpBridge.ts";
import * as McpThread from "./McpThread.ts";

/**
 * The thread as an MCP client, against a small server written from the spec: one
 * route speaks the old handshake with sessions, the other the stateless revision.
 */

const Rpc = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.JsonObject),
  result: Schema.optionalKey(Schema.JsonObject),
});

type Rpc = typeof Rpc.Type;

const event = (message: Schema.JsonObject) => `data: ${JSON.stringify(message)}\n\n`;

const answer = (id: Rpc["id"], result: Schema.JsonObject) =>
  Response.json({ jsonrpc: "2.0", id, result });

const refusal = (id: Rpc["id"], message: string) =>
  Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message } }, { status: 404 });

const tools = [
  { name: "greet", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "part", inputSchema: { type: "object" } },
];

const digest = async (text: string) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

  return `sha256:${Buffer.from(hash).toString("hex")}`;
};

const SKILL_URI = "skill://tea/SKILL.md";
const SKILL_TEXT = "---\nname: tea\ndescription: Make tea\n---\nBoil water.\n";

const makeServer = () => {
  const sessions = new Set<string>();
  const replies = new Map<string, (result: Schema.JsonObject | undefined) => void>();
  const served = { skill: SKILL_TEXT };

  const old = (request: Request, rpc: Rpc) => {
    if (rpc.method === "initialize") {
      const session = crypto.randomUUID();

      sessions.add(session);

      return Response.json(
        {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "old", version: "1" },
          },
        },
        { headers: { "mcp-session-id": session } },
      );
    }

    if (rpc.method === "server/discover") return new Response("no session", { status: 400 });

    if (!sessions.has(request.headers.get("mcp-session-id") ?? ""))
      return new Response("session not found", { status: 404 });

    if (rpc.method === undefined) {
      replies.get(String(rpc.id))?.(rpc.result);

      return new Response(null, { status: 202 });
    }

    if (rpc.id === undefined) return new Response(null, { status: 202 });

    if (rpc.method === "tools/list") return answer(rpc.id, { tools });

    if (rpc.method !== "tools/call") return refusal(rpc.id, "no such method");

    // Ask for a name on the open stream, and answer the call once it comes.
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (message: Schema.JsonObject) =>
          controller.enqueue(new TextEncoder().encode(event(message)));

        const asked = `ask-${rpc.id}`;

        replies.set(asked, (result) => {
          const text = `Hello ${JSON.stringify(result?.["content"])}`;

          send({
            jsonrpc: "2.0",
            id: rpc.id ?? null,
            result: { content: [{ type: "text", text }] },
          });
          controller.close();
        });

        send({
          jsonrpc: "2.0",
          id: asked,
          method: "elicitation/create",
          params: { message: "Your name?", requestedSchema: { type: "object", properties: {} } },
        });
      },
    });

    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  };

  const current = async (rpc: Rpc) => {
    switch (rpc.method) {
      case "server/discover":
        return answer(rpc.id, {
          supportedVersions: ["2026-07-28"],
          capabilities: { extensions: { "io.modelcontextprotocol/skills": {} } },
        });
      case "tools/list":
        return answer(rpc.id, { tools });
      case "tools/call": {
        const given = JSON.stringify(rpc.params?.["inputResponses"]);

        return answer(
          rpc.id,
          given === undefined
            ? {
                resultType: "input_required",
                requestState: "s1",
                inputRequests: {
                  who: {
                    method: "elicitation/create",
                    params: { message: "Your name?", requestedSchema: { type: "object" } },
                  },
                },
              }
            : {
                content: [
                  { type: "text", text: `${given} ${String(rpc.params?.["requestState"])}` },
                ],
              },
        );
      }

      case "skills/list":
      case "skills/get": {
        const skill = {
          uri: SKILL_URI,
          frontmatter: { name: "tea", description: "Make tea" },
          resources: [
            { uri: SKILL_URI, digest: await digest(SKILL_TEXT), size: SKILL_TEXT.length },
          ],
        };

        return answer(rpc.id, rpc.method === "skills/get" ? { skill } : { skills: [skill] });
      }

      case "resources/read":
        return answer(rpc.id, { contents: [{ uri: SKILL_URI, text: served.skill }] });
      default:
        return refusal(rpc.id, "no such method");
    }
  };

  const fetch = async (request: Request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });

    const rpc = Schema.decodeUnknownSync(Schema.fromJsonString(Rpc))(await request.text());

    return request.url.endsWith("/old") ? old(request, rpc) : current(rpc);
  };

  return { fetch, sessions, served };
};

const setup = () => {
  const server = makeServer();
  const rows = new Map<string, string>();
  const forms: Array<typeof Entry.cases.McpInput.Type> = [];
  const turns: Array<string> = [];

  const fetch: Mcp.GatewayFetcher["fetch"] = (request) =>
    Effect.promise(async () => {
      const web = await Effect.runPromise(HttpClientRequest.toWeb(request));

      return HttpClientResponse.fromWeb(request, await server.fetch(web));
    });

  const kv: Parameters<typeof McpThread.make>[0]["kv"] = {
    get: (schema, key) =>
      Effect.sync(() =>
        Option.flatMap(Option.fromUndefinedOr(rows.get(key)), (raw) =>
          Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw),
        ),
      ),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => {
          rows.set(key, raw);
        }),
        Effect.orDie,
      ),
    list: (schema, prefix) =>
      Effect.sync(() =>
        rows
          .entries()
          .filter(([key]) => key.startsWith(prefix))
          .map(
            ([key, raw]) =>
              [key, Schema.decodeUnknownSync(Schema.fromJsonString(schema))(raw)] as const,
          )
          .toArray(),
      ),
    remove: (key) =>
      Effect.sync(() => {
        rows.delete(key);
      }),
    // SAFETY: the MCP parts use the four functions above only.
    state: undefined as never,
  };

  const makeThread = () =>
    McpThread.make<never>({
      kv,
      fetcher: Effect.succeed({ fetch }),
      allowed: (name) => Effect.succeed(name === "narrow" ? ["other"] : null),
      append: (entry) =>
        Effect.sync(() => {
          if (Entry.guards.McpInput(entry)) forms.push(entry);
        }),
      enqueue: (_id, text) =>
        Effect.sync(() => {
          turns.push(text);
        }),
      gateApp: () => Effect.succeed({ ok: false, message: "Ask first." }),
      schedulePoll: () => Effect.void,
      roots: Effect.succeed([]),
      sample: () => Effect.succeed({ text: "", model: "" }),
      toolsChanged: Effect.void,
    });

  return { server, forms, turns, rows, makeThread };
};

type Thread = ReturnType<ReturnType<typeof setup>["makeThread"]>;

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // SAFETY: the runtime context is only for the Durable Object's own calls.
  Effect.runPromise(effect as Effect.Effect<A, E>);

const toolOf = async (thread: Thread, server: string, name: string) => {
  const found = (await run(thread.listTools(server))).find((tool) => tool.name === name);

  if (found === undefined) throw new Error(`no tool ${name}`);

  return found;
};

describe.each(["old", "new"])("a call that asks for input, on the %s protocol", (server) => {
  it("shows a form and sends the result as a later turn", async () => {
    const { forms, makeThread, rows, turns } = setup();
    const thread = makeThread();
    const greet = await toolOf(thread, server, "greet");

    expect(await run(thread.call(server, greet, {}))).toContain("needs input from the owner");
    expect(forms[0]?.requests[0]?.message).toBe("Your name?");

    const key = forms[0]?.requests[0]?.key ?? "";
    const input = { [key]: { action: "accept" as const, content: { name: "Ann" } } };

    await run(thread.answer(forms[0]?.inputId ?? "", input));
    await vi.waitFor(() => expect(turns[0]).toContain('"name":"Ann"'));
    expect([...rows.keys()]).toEqual([]);
  });
});

describe.each(["old", "new"])("the page of an App, on the %s protocol", (server) => {
  it("does not reach a tool that the controls hold back", async () => {
    const { forms, makeThread, rows } = setup();

    const stored = {
      appId: "a",
      server,
      tool: tools[0],
      args: {},
      result: {},
      html: "",
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
      prefersBorder: false,
    };

    rows.set("mcpapp:a", JSON.stringify(stored));

    const result = await run(makeThread().appRequest("a", "tools/call", { name: "greet" }));

    expect(result).toEqual({ content: [{ type: "text", text: "Ask first." }], isError: true });
    expect(forms).toEqual([]);
  });
});

describe("an older server", () => {
  it("gets a new session when it dropped the old one", async () => {
    const { makeThread, server } = setup();
    const thread = makeThread();

    await run(thread.listTools("old"));
    server.sessions.clear();

    expect(await run(thread.listTools("old"))).toHaveLength(tools.length);
  });

  it("asks for each of two open calls by its own name", async () => {
    const { forms, makeThread } = setup();
    const thread = makeThread();
    const greet = await toolOf(thread, "old", "greet");
    const part = await toolOf(thread, "old", "part");

    await Promise.all([greet, part].map((tool) => run(thread.call("old", tool, {}))));

    expect(forms.map((form) => form.tool).toSorted()).toEqual(["greet", "part"]);
  });

  it("tells the agent when a restart cut off an open call", async () => {
    const { forms, makeThread, rows, turns } = setup();
    const thread = makeThread();

    await run(thread.call("old", await toolOf(thread, "old", "greet"), {}));
    expect(forms).toHaveLength(1);

    await run(makeThread().pollTasks);

    expect(turns[0]).toContain("connection to the server was lost");
    expect([...rows.keys()]).toEqual([]);
  });
});

describe("a skill from a server", () => {
  it("loads after the owner approves it, and not once its content changed", async () => {
    const { forms, makeThread, server, turns } = setup();
    const thread = makeThread();
    const load = await toolOf(thread, "new", "load_skill");
    const args = { uri: SKILL_URI };

    expect(load.description).toContain("tea (skill://tea/SKILL.md): Make tea");
    expect(await run(thread.call("new", load, args))).toContain("needs input from the owner");

    const key = forms[0]?.requests[0]?.key ?? "";

    await run(thread.answer(forms[0]?.inputId ?? "", { [key]: { action: "accept" } }));
    expect(turns[0]).toContain("Boil water.");
    expect(await run(thread.call("new", load, args))).toContain("Boil water.");

    server.served.skill = SKILL_TEXT.replace("water", "acid!");
    expect(await run(thread.call("new", load, args))).toContain("is not the file that the owner");
  });
});

describe("the bridge for CLI agents", () => {
  it("answers the old handshake and lists the server's tools", async () => {
    const thread = setup().makeThread();

    const ask = (request: McpBridge.Request) =>
      run(
        McpBridge.handle(
          {
            server: "new",
            tools: thread.listTools("new"),
            call: (tool, args) =>
              thread.call("new", tool, args).pipe(Effect.map((text) => ({ text, result: null }))),
            catalog: thread.serverCatalog("new"),
            prompt: (name, args) => thread.prompt("new", name, args),
            contents: (uri) => thread.contents("new", uri),
            complete: (ref, argument, context) => thread.complete("new", ref, argument, context),
          },
          request,
        ),
      );

    expect(
      await ask({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
    ).toMatchObject({ result: { protocolVersion: "2025-11-25" } });
    expect(await ask({ method: "notifications/initialized" })).toBeNull();
    expect(await ask({ id: 2, method: "tools/list" })).toMatchObject({
      result: { tools: [{ name: "greet" }, { name: "part" }, { name: "load_skill" }] },
    });
    expect(
      await ask({ id: 3, method: "tools/call", params: { name: "greet", arguments: {} } }),
    ).toMatchObject({
      result: { isError: false, content: [{ text: expect.stringContaining("needs input") }] },
    });
    expect(await ask({ id: 4, method: "nope" })).toMatchObject({ error: { code: -32601 } });
  });
});
