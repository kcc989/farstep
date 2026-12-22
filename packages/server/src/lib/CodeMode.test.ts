import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import * as CodeMode from "./CodeMode.ts";
import type { ToolArguments } from "./Mcp.ts";

const noInput = { type: "object" } as const;

/** Run a program over a small shop server, where the owner has turned refunds off. */
const run = async (code: string) => {
  const called: Array<readonly [string, ToolArguments]> = [];

  const result = await Effect.runPromise(
    // SAFETY: the runtime context is only for the thread's own calls, and this shop makes none.
    CodeMode.run(
      {
        sandbox: (options) => new CodemodeSandbox(options),
        groups: [
          {
            server: "shop",
            tools: [
              { name: "orders", inputSchema: noInput },
              { name: "refund", inputSchema: noInput },
            ],
          },
        ],
        gate: (tool) =>
          Effect.succeed(
            tool === "mcp__shop__refund" ? { ok: false, message: "turned off" } : { ok: true },
          ),
        call: (_server, tool, args) =>
          Effect.sync(() => {
            called.push([tool.name, args]);

            return JSON.stringify([{ total: 2 }, { total: 3 }]);
          }),
      },
      code,
    ) as Effect.Effect<{ readonly text: string; readonly isError: boolean }>,
  );

  return { ...result, called };
};

it("gives back only what the program returns", async () => {
  const { called, text } = await run(
    "const orders = await tools.shop__orders({ page: 1 }); return orders.reduce((sum, { total }) => sum + total, 0);",
  );

  expect(text).toBe("5");
  expect(called).toEqual([["orders", { page: 1 }]]);
});

it("holds the owner's rules for each call, and says what already ran", async () => {
  const { called, isError, text } = await run(
    "await tools.shop__orders({}); await tools.shop__refund({}); return 'refunded';",
  );

  expect(isError).toBe(true);
  expect(text).toContain("not run: turned off");
  expect(text).toContain("shop__orders (ok)");
  expect(called).toHaveLength(1);
});

it("has no network and no environment", async () => {
  const { text } = await run("return [typeof fetch, typeof process, typeof require].join();");

  expect(text).toBe("undefined,undefined,undefined");
});
