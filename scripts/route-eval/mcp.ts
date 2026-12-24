#!/usr/bin/env bun
/**
 * The eval's tools as an MCP server on stdio, for the "claude" backend. Handoffs are added to
 * the file in ROUTE_EVAL_LOG, one JSON object a line.
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type * as Schema from "effect/Schema";
import { answer, type Caller, type Handoff, isLast, toolsOf } from "./tools.ts";

const log = process.env["ROUTE_EVAL_LOG"] ?? "/dev/null";
const handoffs: Array<Handoff> = [];
let ended = false;

const caller: Caller = {
  kind: process.env["ROUTE_EVAL_KIND"] === "worker" ? "worker" : "orchestrator",
  words: process.env["ROUTE_EVAL_WORDS"] ?? "",
};

interface Request {
  readonly id?: string | number;
  readonly method: string;
  readonly params?: {
    readonly protocolVersion?: string;
    readonly name?: string;
    readonly arguments?: Schema.JsonObject;
  };
}

const resultOf = ({ method, params }: Request) => {
  if (method === "initialize")
    return {
      protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "project", version: "1.0.0" },
    };

  // As in production, the CLI must not hide these behind its tool search.
  if (method === "tools/list")
    return {
      tools: toolsOf(caller.kind).map((tool) => ({
        ...tool,
        _meta: { "anthropic/alwaysLoad": true },
      })),
    };

  if (method === "tools/call") {
    const args = params?.arguments ?? {};
    const reply = answer(caller, params?.name ?? "", args, handoffs);

    if (reply.handoff !== null && !ended) {
      handoffs.push(reply.handoff);
      appendFileSync(log, `${JSON.stringify(reply.handoff)}\n`);
    }

    ended ||= isLast(args, reply);

    return { content: [{ type: "text", text: reply.text }], isError: reply.isError };
  }

  return {};
};

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue;

  // SAFETY: the Claude CLI writes one JSON-RPC message a line.
  const request = JSON.parse(line) as Request;

  if (request.id === undefined) continue;

  process.stdout.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: request.id, result: resultOf(request) })}\n`,
  );
}
