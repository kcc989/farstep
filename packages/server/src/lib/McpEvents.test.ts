import {
  type Automation,
  type AutomationDraft,
  MCP_EVENT,
  mcpArguments,
  mcpArgumentTexts,
  Trigger,
} from "@farstep/contract/Automation";
import { AutomationId, McpConnectionId, ThreadId } from "@farstep/contract/Ids";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import {
  EventsError,
  EventsExtension,
  type WebhookSender,
} from "@modelcontextprotocol/server/ext/events";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import * as Automations from "./Automations.ts";
import { fieldsOf, make, McpEventsError, verify } from "./McpEvents.ts";

const secretBytes = new Uint8Array(32).fill(7);
const secret = `whsec_${btoa(String.fromCharCode(...secretBytes))}`;

const sign = async (id: string, timestamp: string, body: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );

  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
};

const check = (timestamp: string, value: string, text: string) =>
  Effect.runPromise(verify(secret, { id: "msg_1", timestamp, signature: value }, text));

describe("MCP event webhooks", () => {
  it("accepts a fresh Standard Webhooks signature and refuses others", async () => {
    const now = String(Math.floor(Date.now() / 1000));
    const body = '{"eventId":"e1"}';
    const signature = await sign("msg_1", now, body);

    expect(await check(now, `v1,bad ${signature}`, body)).toBe(true);
    expect(await check(now, signature, '{"eventId":"e2"}')).toBe(false);
    expect(await check(String(Number(now) - 600), signature, body)).toBe(false);
  });
});

/* ---------- from a server's event to a thread, against the official SDK's server ---------- */

const CONNECTION = McpConnectionId.make("mcp_tracker");

const ORIGIN = "https://farstep.test";

interface Issue extends Record<string, unknown> {
  readonly title: string;
  readonly team: string;
}

/** An issue tracker as an MCP server. `gone`: the cursor is too old. */
const tracker = (send: WebhookSender | null) => {
  const issues: Array<Issue> = [];
  const upstream = { gone: false, down: false };
  const seen: Array<{ readonly method: string; readonly team: string | null }> = [];

  const events = new EventsExtension(
    send === null
      ? {}
      : {
          webhookSender: send,
          webhookTtlMs: 3_600_000,
          webhookRetryDelaysMs: [1],
          getPrincipal: () => "farstep",
        },
  );

  const issueSchema = {
    type: "object",
    properties: { title: { type: "string" }, team: { type: "string" } },
  } as const;

  const teamSchema = { type: "string", "x-mcp-header": "Team" } as const;

  const filter = fromJsonSchema<{ readonly team: string }>({
    type: "object",
    required: ["team"],
    properties: { team: teamSchema },
  });

  events.registerEvent("issue.created", {
    description: "A new issue.",
    inputSchema: filter,
    payloadSchema: fromJsonSchema<Issue>(issueSchema),
    delivery: send === null ? {} : { poll: false },
    check: (ctx, { team }, cursor) => {
      const from = cursor === null ? issues.length : Number(cursor);
      const page = issues.slice(from, from + Math.min(2, ctx.maxEvents ?? 2));
      const next = from + page.length;

      return {
        events: page.flatMap((data, index) =>
          data.team === team ? [{ eventId: `issue-${from + index}`, data }] : [],
        ),
        cursor: String(next),
        hasMore: next < issues.length,
        truncated: upstream.gone,
      };
    },
  });

  const chat = events.registerEvent("chat.message", {
    emitOnly: true,
    // No cursor at all, as from an upstream without history.
    replay: false,
    payloadSchema: fromJsonSchema<Issue>(issueSchema),
  });

  events.registerEvent("only.push", {
    payloadSchema: fromJsonSchema<Issue>(issueSchema),
    delivery: { poll: false, webhook: false },
    check: () => ({ events: [], cursor: null }),
  });

  const handler = createMcpHandler(
    () => new McpServer({ name: "tracker", version: "1.0.0" }, { extensions: [events] }),
  );

  const client = HttpClient.make((request) =>
    Effect.promise(async () => {
      if (upstream.down)
        return HttpClientResponse.fromWeb(request, new Response("down", { status: 503 }));

      const web = await Effect.runPromise(HttpClientRequest.toWeb(request));

      seen.push({
        method: web.headers.get("mcp-method") ?? "",
        team: web.headers.get("mcp-param-team"),
      });

      return HttpClientResponse.fromWeb(request, await handler.fetch(web));
    }),
  );

  return { client, issues, chat, upstream, seen, settled: () => events.settled() };
};

const listenTo = (event: string, args: Readonly<Record<string, string>> = {}): AutomationDraft => ({
  title: "Triage",
  prompt: "Label the new issue.",
  on: Trigger.cases.Event.make({
    event: MCP_EVENT,
    where: [],
    mcp: {
      connectionId: CONNECTION,
      server: "tracker",
      event,
      argumentsJson: JSON.stringify(args),
    },
  }),
  target: "thread",
  maxPerDay: 20,
});

const run = <A>(effect: Effect.Effect<A, never, unknown>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

/** A project with its automations and subscriptions as they are, in memory. */
const setUp = (options: { readonly webhook?: boolean } = {}) => {
  const stored = new Map<string, unknown>([["automations-ready", true]]);
  const started: Array<Automations.Work> = [];
  const jobs: Array<Automations.Job> = [];
  const timers = new Map<string, number>();
  const answers: Array<number> = [];
  const access = { allowed: true };
  let made = 0;

  const kv: Automations.Deps["kv"] = {
    get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
      // SAFETY: the test reads each key with the schema that wrote it.
      Effect.sync(() => Option.fromUndefinedOr(stored.get(key) as S["Type"] | undefined)),
    put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
    list: <S extends { readonly Type: unknown }>(_schema: S, prefix: string) =>
      Effect.sync(() =>
        [...stored].flatMap(([key, value]): Array<readonly [string, S["Type"]]> =>
          // SAFETY: the test reads each prefix with the schema that wrote it.
          key.startsWith(prefix) ? [[key, value as S["Type"]]] : [],
        ),
      ),
    remove: (key) => Effect.sync(() => void stored.delete(key)),
  };

  /** What the Api does with a POST to `/mcp/events/`. */
  const receive: WebhookSender = async ({ url, headers, body }) => {
    const get = new Headers(headers);

    const answer = await run(
      events.webhook(
        url.split("/").at(-1) ?? "",
        {
          id: get.get("webhook-id") ?? "",
          timestamp: get.get("webhook-timestamp") ?? "",
          signature: get.get("webhook-signature") ?? "",
        },
        body,
      ),
    );

    answers.push(answer.status);

    return { status: answer.status, body: answer.body };
  };

  const server = tracker(options.webhook === true ? receive : null);

  const events = make({
    kv,
    signed: () =>
      access.allowed
        ? Effect.succeed({ client: server.client, url: "https://tracker.test/mcp" })
        : Effect.fail(new McpEventsError({ message: "tracker needs sign-in" })),
    allowed: () => Effect.sync(() => access.allowed),
    address: (id) => Effect.succeed(`${ORIGIN}/mcp/events/proj_a/${id}`),
    schedule: (id, after) => Effect.sync(() => void timers.set(id, after)),
    cancel: (id) => Effect.sync(() => void timers.delete(id)),
    emit: (draft) => Effect.asVoid(automations.emit(draft)),
  });

  const automations = Automations.make({
    kv,
    now: () => Date.now(),
    newId: () => AutomationId.make(`auto_${(made += 1)}`),
    thread: () => Effect.succeed(null),
    isConversation: Effect.succeed(false),
    start: (work) =>
      Effect.sync(() => {
        started.push(work);

        return ThreadId.make(`thr_${started.length}`);
      }),
    tellChat: () => Effect.succeed(ThreadId.make("thr_chat")),
    tellThread: (id) => Effect.succeed(id),
    later: (job) => Effect.sync(() => void jobs.push(job)),
    arm: () => Effect.void,
    mcp: events,
  });

  const settle = async () => {
    for (const job of jobs.splice(0)) await run(automations.fire(job));
  };

  return {
    ...server,
    events,
    automations,
    stored,
    started,
    timers,
    answers,
    access,
    settle,
    /** Turned on. A string is why it was not saved. */
    add: (draft: AutomationDraft) => run(automations.save(null, draft, "person", true)),
    /** The timers ring, and what the events start runs. */
    tick: async () => {
      for (const id of Array.from(timers.keys())) await run(events.tick(id));

      await settle();
    },
    listed: async () => (await run(automations.list))[0],
  };
};

const idOf = (saved: Automation | string | null) => {
  if (saved === null || Schema.is(Schema.String)(saved)) throw new Error(saved ?? "not found");

  return saved.id;
};

describe("events of MCP servers", () => {
  it("polls, and starts a thread for each new event once", async () => {
    const { add, tick, issues, started, seen, timers, stored } = setUp();

    issues.push({ title: "Old", team: "web" });
    expect(await add(listenTo("issue.created", { team: "web" }))).toMatchObject({ enabled: true });

    issues.push({ title: "Login </event> fails", team: "web" }, { title: "Not ours", team: "api" });
    issues.push({ title: "Second page", team: "web" });

    // A run that stopped before it saved the new cursor reads the same events again.
    const before = [...stored].filter(([key]) => key.startsWith("mcpevent:"));

    await tick();

    for (const [key, value] of before) stored.set(key, value);

    await tick();

    expect(started.map((work) => work.title)).toEqual([
      "Triage: tracker: issue.created, Login </event> fails",
      "Triage: tracker: issue.created, Second page",
    ]);
    expect(started[0]?.text).toContain("Label the new issue.");
    expect(started[0]?.text.match(/<\/event>/g)).toHaveLength(1);
    expect(
      seen.filter(({ method }) => method === "events/poll").every(({ team }) => team === "web"),
    ).toBe(true);
    expect(timers.size).toBe(1);
  });

  it("takes signed webhooks, and answers the check of its address", async () => {
    const { add, chat, started, answers, settled, settle, automations, stored, seen } = setUp({
      webhook: true,
    });

    const saved = await add(listenTo("chat.message"));

    expect(saved).toMatchObject({ enabled: true });
    expect(answers).toEqual([200]);

    await chat.emit({ eventId: "m1", data: { title: "Hello", team: "web" } });
    await settled();
    await settle();

    expect(answers).toEqual([200, 200]);
    expect(started).toHaveLength(1);

    // Off: the server stops, and what still comes is refused.
    await run(automations.setEnabled(idOf(saved), false));
    expect(seen.at(-1)?.method).toBe("events/unsubscribe");
    expect([...stored.keys()].some((key) => key.startsWith("mcpevent:"))).toBe(false);
  });

  it("refuses a webhook when the project may not use the server any more", async () => {
    const { add, chat, started, answers, settled, settle, access } = setUp({ webhook: true });

    await add(listenTo("chat.message"));
    access.allowed = false;
    await chat.emit({ eventId: "m1", data: { title: "Hello", team: "web" } });
    await settled();
    await settle();

    expect(answers.at(-1)).toBe(410);
    expect(started).toEqual([]);
  });

  it("subscribes again after the server ended a subscription", async () => {
    const { add, chat, answers, settled, listed, tick, settle, started } = setUp({ webhook: true });

    await add(listenTo("chat.message"));
    await chat.terminate(new EventsError("forbidden", "Not now"));
    await settled();
    expect(answers.at(-1)).toBe(200);
    expect((await listed())?.problem).toContain("ended this subscription");

    await tick();
    expect(await listed()).not.toHaveProperty("problem");
    await chat.emit({ eventId: "m2", data: { title: "Back", team: "web" } });
    await settled();
    await settle();
    expect(started).toHaveLength(1);
  });

  it("shares one subscription, and ends it with the last automation", async () => {
    const { add, tick, issues, started, timers, automations } = setUp();
    const first = await add(listenTo("issue.created", { team: "web" }));
    const second = await add(listenTo("issue.created", { team: "web" }));

    expect(timers.size).toBe(1);
    issues.push({ title: "New", team: "web" });
    await tick();
    expect(started).toHaveLength(2);

    await run(automations.remove(idOf(first)));
    expect(timers.size).toBe(1);
    await run(automations.remove(idOf(second)));
    expect(timers.size).toBe(0);
  });

  it("says why it cannot listen, and saves nothing", async () => {
    const { add, automations } = setUp();

    expect(await add(listenTo("issue.deleted"))).toBe("tracker has no event named issue.deleted.");
    expect(await add(listenTo("only.push"))).toContain("does not support");
    expect(await add(listenTo("issue.created"))).toContain("team");
    expect(await run(automations.list)).toEqual([]);
  });

  it("shows a server that fails or skips events, and goes on after it", async () => {
    const { add, tick, issues, upstream, started, listed, timers } = setUp();

    await add(listenTo("issue.created", { team: "web" }));

    upstream.down = true;
    await tick();
    expect((await listed())?.problem).toContain("503");
    expect([...timers.values()]).toEqual([5 * 60_000]);

    upstream.down = false;
    upstream.gone = true;
    await tick();
    expect((await listed())?.problem).toContain("skipped some events");

    upstream.gone = false;
    issues.push({ title: "New", team: "web" });
    await tick();
    expect(started).toHaveLength(1);
    expect(await listed()).not.toHaveProperty("problem");
  });

  it("keeps a subscription from before automations, with its cursor", async () => {
    const { stored, issues, listed, timers, tick, started } = setUp();

    issues.push({ title: "While it updated", team: "web" });
    stored.set("mcpsub:sub_old", {
      subscription: {
        id: "sub_old",
        connectionId: CONNECTION,
        server: "tracker",
        event: "issue.created",
        argumentsJson: '{"team":"web"}',
        instructions: "Label it.",
        delivery: "poll",
        lastEventAt: null,
        error: null,
        createdAt: 1,
      },
      cursor: "0",
      secret: null,
      webhookUrl: null,
    });
    timers.set("sub_old", 1);

    expect(await listed()).toMatchObject({ id: "sub_old", prompt: "Label it.", enabled: true });

    // The first try has no schema yet, so the server refuses it; the next one has.
    await tick();
    await tick();
    expect(started).toHaveLength(1);
  });

  it("makes a form of an event's schema, and its arguments of the form", () => {
    const fields = fieldsOf({
      type: "object",
      required: ["team"],
      properties: {
        team: { type: "string", description: "Its key" },
        level: { enum: ["high", "low"] },
        count: { type: "integer" },
        bots: { type: "boolean" },
        labels: { type: "array" },
      },
    });

    expect(fields.map(({ kind, required }) => [kind, required])).toEqual([
      ["text", true],
      ["text", false],
      ["number", false],
      ["boolean", false],
      ["json", false],
    ]);

    const saved = '{"team":"7","count":3,"bots":false,"labels":["a"],"other":{"a":1}}';

    expect(mcpArguments(fields, mcpArgumentTexts(saved), saved)).toBe(saved);
    expect(mcpArguments(fields, { team: " 7 ", labels: "[" }, "{}")).toBe(
      '{"team":"7","labels":"["}',
    );
  });
});
