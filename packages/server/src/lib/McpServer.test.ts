import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import * as McpServer from "./McpServer.ts";

const server = {
  name: "farstep-test",
  tools: Effect.succeed([{ name: "echo" }]),
  call: ({ name }: McpServer.ToolCall) =>
    Effect.succeed(
      name === "echo"
        ? { text: "hello", isError: false }
        : { text: `No tool named ${name}.`, isError: true },
    ),
};

const ask = (body: McpServer.Body) => Effect.runPromise(McpServer.handle(server, body));

it("answers each request of a batch, and no notification", async () => {
  const started = { jsonrpc: "2.0", method: "notifications/initialized" };

  expect(await ask(started)).toBeNull();
  expect(await ask([started])).toBeNull();

  expect(
    await ask([
      started,
      { id: 1, method: "tools/list" },
      { id: "b", method: "tools/call", params: { name: "echo" } },
    ]),
  ).toMatchObject([
    { id: 1, result: { tools: [{ name: "echo" }] } },
    { id: "b", result: { content: [{ type: "text", text: "hello" }], isError: false } },
  ]);
});

it("tells a method that it does not know from a tool that failed", async () => {
  expect(await ask({ id: 1, method: "prompts/list" })).toMatchObject({ error: { code: -32601 } });

  expect(await ask({ id: 2, method: "tools/call", params: { name: "gone" } })).toMatchObject({
    result: { isError: true },
  });
});
