import { createHmac } from "node:crypto";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import {
  actionOf,
  calledTools,
  graphqlWrites,
  parseWebhook,
  signatureValid,
  toolWrites,
  WebhookAction,
} from "./Linear.ts";

describe("which Linear calls change something", () => {
  it("reads get/list/search tools, writes the rest", () => {
    expect(toolWrites("list_issues")).toBe(false);
    expect(toolWrites("get_issue")).toBe(false);
    expect(toolWrites("create_issue")).toBe(true);
    expect(toolWrites("update_issue")).toBe(true);
    expect(
      calledTools(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "create_comment" },
        }),
      ),
    ).toEqual(["create_comment"]);
    expect(calledTools(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))).toEqual(
      [],
    );
  });

  it("lets session reports through but not other mutations", () => {
    expect(graphqlWrites("query { issues { nodes { id } } }")).toBe(false);
    expect(
      graphqlWrites(
        "mutation A($input: AgentActivityCreateInput!) { agentActivityCreate(input: $input) { success } }",
      ),
    ).toBe(false);
    expect(graphqlWrites("mutation { issueCreate(input: {}) { success } }")).toBe(true);
    expect(
      graphqlWrites(
        "mutation { agentActivityCreate(input: {}) { success } issueDelete(id: 1) { success } }",
      ),
    ).toBe(true);
    expect(graphqlWrites("mutation { x }")).toBe(true);
    expect(graphqlWrites(null)).toBe(true);
  });
});

describe("webhooks", () => {
  it("checks Linear's hex signature", async () => {
    const body = '{"type":"AgentSessionEvent"}';
    const signature = createHmac("sha256", "lin_wh_secret").update(body).digest("hex");

    expect(await Effect.runPromise(signatureValid("lin_wh_secret", body, signature))).toBe(true);
    expect(await Effect.runPromise(signatureValid("other", body, signature))).toBe(false);
  });

  it("starts a thread for a new agent session and continues it on a prompt", () => {
    const created = parseWebhook(
      JSON.stringify({
        type: "AgentSessionEvent",
        action: "created",
        webhookTimestamp: Date.now(),
        agentSession: { id: "s1", issue: { id: "i1", identifier: "ENG-1", title: "Fix login" } },
        promptContext: "<issue>Fix login</issue>",
      }),
    );

    const start = created === null ? null : actionOf(created);

    expect(start !== null && WebhookAction.$is("Start")(start) ? start.title : null).toBe(
      "ENG-1 Fix login",
    );
    expect(
      start !== null && WebhookAction.$is("Start")(start)
        ? start.task.includes("<issue>Fix login</issue>")
        : false,
    ).toBe(true);

    const prompted = parseWebhook(
      JSON.stringify({
        type: "AgentSessionEvent",
        action: "prompted",
        agentSession: { id: "s1" },
        agentActivity: { content: { body: "also add a test" } },
      }),
    );

    expect(prompted === null ? null : actionOf(prompted)).toEqual(
      WebhookAction.Prompt({ sessionId: "s1", text: "From Linear:\n\nalso add a test" }),
    );
  });
});
