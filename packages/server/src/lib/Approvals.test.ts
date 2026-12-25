import { DEFAULT_CONTROLS, type EffectiveControls } from "@farstep/contract/Controls";
import { ThreadId } from "@farstep/contract/Ids";
import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import * as Approvals from "./Approvals.ts";
import { CALL_LIMIT, type Opinion } from "./AutoMode.ts";

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // SAFETY: the runtime context is only for the Durable Object's own calls.
  Effect.runPromise(effect as Effect.Effect<A, E>);

const setup = (
  controls: Partial<EffectiveControls>,
  opinion: Opinion = { kind: "run" },
  unattended = false,
) => {
  const judged: Array<Parameters<Approvals.Deps["judge"]>> = [];
  const rows = new Map<string, string>();
  const asked: Array<typeof Entry.cases.Approval.Type> = [];
  const turns: Array<string> = [];
  const done: Array<typeof Entry.cases.ApprovalDone.Type> = [];
  let grants: Approvals.Grants = { always: [], once: [] };

  const kv: Approvals.Deps["kv"] = {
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
    // SAFETY: approvals use the four functions above only.
    state: undefined as never,
  };

  const approvals = Approvals.make({
    kv,
    controls: Effect.succeed({ ...DEFAULT_CONTROLS, ...controls }),
    grants: Effect.sync(() => grants),
    saveGrants: (next) =>
      Effect.sync(() => {
        grants = next;
      }),
    unattended: Effect.succeed(unattended),
    judge: (...call) =>
      Effect.sync(() => {
        judged.push(call);

        return opinion;
      }),
    append: (entry) =>
      Effect.sync(() => {
        if (Entry.guards.Approval(entry)) asked.push(entry);

        if (Entry.guards.ApprovalDone(entry)) done.push(entry);
      }),
    enqueue: (_id, text, shown) =>
      Effect.sync(() => {
        turns.push(text);

        if (Entry.guards.ApprovalDone(shown)) done.push(shown);
      }),
  });

  const page = async (input = "{}") =>
    (await run(approvals.gateApp("app_1", "linear", "create_issue", input))).ok;

  const answer = (decision: Approvals.Decision, reason?: string) =>
    run(approvals.answer(asked.at(-1)?.approvalId ?? "", decision, reason));

  return { answer, approvals, asked, done, judged, page, turns };
};

const KEY = "mcp__linear__create_issue";

describe("a tool call from the page of an MCP App", () => {
  it("follows the rules of the chat", async () => {
    expect(await setup({}).page()).toBe(true);
    expect(await setup({ rules: { [KEY]: "deny" } }).page()).toBe(false);
    expect(await setup({ rules: { mcp__linear: "deny" } }).page()).toBe(false);
    expect(await setup({ servers: { linear: false } }).page()).toBe(false);
  });

  it("asks once, and one yes is good for one call of the page", async () => {
    const { answer, approvals, asked, page, turns } = setup({ rules: { [KEY]: "ask" } });

    expect([await page(), await page(), await page('{"a":1}')]).toEqual([false, false, false]);
    expect(asked).toHaveLength(1);
    expect(await run(approvals.open)).toEqual([]);

    await answer("once");

    expect((await run(approvals.gate(KEY, "{}"))).ok).toBe(false);
    expect([await page(), await page()]).toEqual([true, false]);
    expect(turns).toEqual([]);
  });

  it("is checked by auto mode, which hears that a page made the call", async () => {
    const { answer, asked, judged, page } = setup({}, { kind: "stop", reason: "It pays." });

    expect(await page()).toBe(false);
    expect(judged[0]?.[3]).toBe("linear");
    expect(asked.map((entry) => entry.reason)).toEqual(["It pays."]);

    await answer("once");

    expect(await page()).toBe(true);
  });

  it("gets no more questions after three denials", async () => {
    const { answer, asked, page, turns } = setup({ rules: { [KEY]: "ask" } });

    for (const reason of ["", "", "Not this team."]) {
      expect(await page()).toBe(false);
      await answer("deny", reason);
    }

    expect(await page()).toBe(false);
    expect(asked).toHaveLength(3);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toContain("Not this team.");
  });
});

describe("auto mode", () => {
  const STOP: Opinion = { kind: "stop", reason: "It deletes production data." };
  const DROP = JSON.stringify({ command: "psql $PROD -c 'drop table users'" });

  it("asks no model about a safe call, a rule or a tool of Farstep", async () => {
    const { approvals, judged } = setup({ rules: { mcp__neon: "allow", web_fetch: "ask" } }, STOP);

    expect((await run(approvals.gate("bash", '{"command":"git status"}'))).ok).toBe(true);
    expect((await run(approvals.gate("mcp__neon__run_sql", "{}"))).ok).toBe(true);
    expect((await run(approvals.gate("mcp__project__change_open", "{}"))).ok).toBe(true);
    expect((await run(approvals.gate("web_fetch", "{}"))).ok).toBe(false);
    expect(judged).toEqual([]);
  });

  it("stops a call with the reason, asks once, and one yes is good for one call", async () => {
    const { answer, approvals, asked } = setup({}, STOP);
    const first = await run(approvals.gate("bash", DROP));

    expect(first.ok ? "" : first.message).toContain("It deletes production data.");
    expect((await run(approvals.gate("bash", DROP))).ok).toBe(false);
    expect(asked.map((entry) => entry.reason)).toEqual(["It deletes production data."]);

    await answer("once");

    expect((await run(approvals.gate("bash", DROP))).ok).toBe(true);
    expect((await run(approvals.gate("bash", DROP))).ok).toBe(false);
  });

  it("takes a yes for the chat as calls like this one, not as the whole tool", async () => {
    const { answer, approvals, judged } = setup({}, STOP);

    await run(approvals.gate("bash", DROP));
    await answer("always");

    expect((await run(approvals.gate("bash", DROP))).ok).toBe(true);
    expect((await run(approvals.gate("bash", DROP))).ok).toBe(true);
    expect((await run(approvals.gate("bash", '{"command":"npm publish"}'))).ok).toBe(false);
    expect(judged.at(-1)?.[2].allowed).toEqual([{ tool: "bash", input: DROP }]);
  });

  it("takes back the questions of finished work, but not one that Farstep always asks", async () => {
    const { answer, approvals, asked, done, turns } = setup({}, STOP);

    await run(approvals.gate("bash", DROP));
    await run(approvals.approve("mcp__project__change_merge", "{}"));

    expect(await run(approvals.withdraw(() => true))).toBe(1);
    expect(done).toMatchObject([{ approvalId: asked[0]?.approvalId, withdrawn: true }]);
    expect((await run(approvals.open)).map(({ tool }) => tool)).toEqual([
      "mcp__project__change_merge",
    ]);

    // A late answer to the old card finds nothing, and the call is still stopped.
    await run(approvals.answer(asked[0]?.approvalId ?? "", "once"));

    expect(turns).toEqual([]);
    expect((await run(approvals.gate("bash", DROP))).ok).toBe(false);

    await answer("once");

    expect((await run(approvals.gate("bash", DROP))).ok).toBe(true);
  });

  it("shows the person all of the longest call that it can stop", async () => {
    const { approvals, asked } = setup({}, STOP);
    const command = `psql $PROD -c '${"x".repeat(CALL_LIMIT - 100)}'; echo end`;

    await run(approvals.gate("bash", JSON.stringify({ command })));

    expect(asked[0]?.card?.code).toBe(command);
    expect(asked[0]?.input).toContain("echo end");
  });

  it("sends a call that is too long back to the agent, and asks nobody", async () => {
    const { approvals, asked, page } = setup({}, { kind: "long" });
    const verdict = await run(approvals.gate("bash", DROP));

    expect(verdict.ok ? "" : verdict.message).toContain("edit tool");
    expect((await run(approvals.gate("bash", DROP))).ok).toBe(false);
    expect(await page()).toBe(false);
    expect(asked).toEqual([]);
  });

  it("does not run a call that no model judged, asks on the second try, and tells the model of a denial", async () => {
    const { answer, approvals, asked, judged } = setup(
      {},
      { kind: "unsure", reason: "No answer." },
    );

    expect((await run(approvals.gate("bash", DROP))).ok).toBe(false);
    expect(asked).toEqual([]);

    expect((await run(approvals.gate("bash", DROP))).ok).toBe(false);
    expect(asked).toHaveLength(1);

    await answer("deny");
    await run(approvals.gate("bash", DROP));

    expect(judged.at(-1)?.[2].denied).toEqual([{ tool: "bash", input: DROP }]);
  });

  it("checks a review agent's calls too, and asks nobody", async () => {
    const { approvals, asked } = setup({ rules: { bash: "allow" } }, STOP, true);
    const verdict = await run(approvals.gate("bash", DROP));

    expect(verdict.ok ? "" : verdict.message).toContain("Nobody can allow it here");
    expect((await run(approvals.gate("bash", '{"command":"git status"}'))).ok).toBe(true);
    expect(asked).toEqual([]);
  });
});

it("shows the answer in the words of the button, or in the person's own", async () => {
  const { answer, approvals, done } = setup({ rules: { bash: "ask" } });
  const command = (text: string) => run(approvals.gate("bash", JSON.stringify({ command: text })));

  await command("ls");
  await answer("once");
  await command("pwd");
  await answer("deny", " Use the other folder ");

  expect(done.map((entry) => entry.said)).toEqual(["Run it", "Use the other folder"]);
});

describe("a merge that the person allowed", () => {
  const MERGE = "mcp__project__change_merge";
  const change = ThreadId.make("thr_a");

  const ask = async (chat: ReturnType<typeof setup>, repository: string, threadId = change) => {
    const merge = { threadId, repository, head: "abc", patch: null };

    await run(chat.approvals.approve(MERGE, repository, true, undefined, merge));

    return chat.asked.at(-1)?.approvalId ?? "";
  };

  it("answers the cards about that change only, and the agent need not call again", async () => {
    const chat = setup({});
    const card = await ask(chat, "acme/app");

    await ask(chat, "acme/docs");
    await ask(chat, "acme/other", ThreadId.make("thr_b"));

    expect(await run(chat.approvals.mergeAsked(card))).toMatchObject({ head: "abc" });

    await run(chat.approvals.merging(change, "acme/app", true));

    expect(chat.done.map((entry) => entry.approvalId)).toEqual([card]);
    expect(chat.turns).toHaveLength(1);
    expect(chat.turns[0]).toContain("Do not call change_merge for it again");
    expect(await run(chat.approvals.open)).toHaveLength(2);

    // The answer of the same press finds nothing left to do.
    await run(chat.approvals.answer(card, "once"));

    expect(chat.turns).toHaveLength(1);
  });

  it("tells the agent when the yes holds for the whole goal", async () => {
    const chat = setup({});

    await ask(chat, "acme/app");
    await run(chat.approvals.merging(change, "acme/app", true, true));

    expect(chat.turns[0]).toContain("the other merges of this goal");
  });

  it("closes the card with no turn when the thread merges already", async () => {
    const chat = setup({});

    await ask(chat, "acme/app");
    await run(chat.approvals.merging(change, null, false));

    expect([chat.done.length, chat.turns.length]).toEqual([1, 0]);
    expect(await run(chat.approvals.open)).toEqual([]);
  });

  it("keeps only the newest card about a change", async () => {
    const chat = setup({});
    const old = await ask(chat, "acme/app");
    const merge = { threadId: change, repository: "acme/app", head: "def", patch: null };

    await run(chat.approvals.approve(MERGE, "newer commit", true, undefined, merge));

    expect(chat.done).toMatchObject([
      { approvalId: old, withdrawn: true, over: "A newer card asks this." },
    ]);
    expect(await run(chat.approvals.open)).toHaveLength(1);
  });
});

describe("a question that something else answered", () => {
  it("closes once, and gives no permission", async () => {
    const { approvals, asked, done, turns } = setup({ rules: { bash: "ask" } });

    await run(approvals.gate("bash", "{}"));

    const id = asked[0]?.approvalId ?? "";
    const over = [{ id, done: true, how: "It is done.", tell: "Go on." }];

    await run(approvals.close(over));
    await run(approvals.close(over));

    expect(done).toMatchObject([{ approvalId: id, over: "It is done." }]);
    expect(turns).toEqual(["Go on."]);
    expect((await run(approvals.gate("bash", "{}"))).ok).toBe(false);
  });

  it("closes when the owner allows the tool on another card", async () => {
    const { answer, approvals, done } = setup({ rules: { [KEY]: "ask" } });

    await run(approvals.gate(KEY, '{"a":1}'));
    await run(approvals.gate(KEY, '{"a":2}'));
    await run(approvals.closeRuled);
    expect(done).toEqual([]);

    await answer("always");
    await run(approvals.closeRuled);

    expect(done).toHaveLength(2);
    expect(await run(approvals.open)).toEqual([]);
  });
});
