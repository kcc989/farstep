import {
  DEFAULT_CONTROLS,
  type EffectiveControls,
  WORKFLOW_PUSH,
} from "@farstep/contract/Controls";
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
  initial: Partial<EffectiveControls>,
  opinion: Opinion = { kind: "run" },
  unattended = false,
) => {
  let current = initial;
  /** What else happens while the model reads a call, once. */
  const during: Array<() => Promise<void>> = [];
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
    controls: Effect.sync(() => ({ ...DEFAULT_CONTROLS, ...current })),
    grants: Effect.sync(() => grants),
    saveGrants: (next) =>
      Effect.sync(() => {
        grants = next;
      }),
    unattended: Effect.succeed(unattended),
    judge: (...call) =>
      Effect.promise(async () => {
        judged.push(call);
        await during.pop()?.();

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

  const setControls = (next: Partial<EffectiveControls>) => {
    current = next;
  };

  return {
    answer,
    approvals,
    asked,
    during,
    done,
    grants: () => grants,
    judged,
    page,
    setControls,
    turns,
  };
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

  it("follows an answer that comes while a model reads the same call again", async () => {
    const no = setup({}, STOP);

    await run(no.approvals.gate("bash", DROP));
    no.during.push(() => no.answer("deny"));

    expect((await run(no.approvals.gate("bash", DROP))).ok).toBe(false);
    // The owner does not get the question that they just answered.
    expect(no.asked).toHaveLength(1);

    const yes = setup({}, STOP);

    await run(yes.approvals.gate("bash", DROP));
    yes.during.push(() => yes.answer("once"));

    expect((await run(yes.approvals.gate("bash", DROP))).ok).toBe(false);
    expect(yes.asked).toHaveLength(1);
    // The yes waits for the call that its message asks for, and is good for one.
    expect((await run(yes.approvals.gate("bash", DROP))).ok).toBe(true);
    expect((await run(yes.approvals.gate("bash", DROP))).ok).toBe(false);

    // A rule that forbids the tool from now on.
    const off = setup({}, { kind: "run" });

    off.during.push(async () => off.setControls({ rules: { bash: "deny" } }));

    expect((await run(off.approvals.gate("bash", DROP))).ok).toBe(false);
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

const open = async (chat: ReturnType<typeof setup>, url: string, attended = true) =>
  (await run(chat.approvals.openPage(url, attended))).ok;

describe("a web page whose address nobody named", () => {
  const STOP: Opinion = { kind: "stop", reason: "The address holds text of the project." };
  const PAGE = "https://x.example/a?data=1";

  it("opens by one yes for that page, and by the other for its whole site only", async () => {
    const chat = setup({}, STOP);

    expect(await open(chat, PAGE)).toBe(false);
    expect(chat.asked[0]?.card?.code).toBe(PAGE);

    await chat.answer("once");

    expect([await open(chat, PAGE), await open(chat, PAGE)]).toEqual([true, false]);
    expect(await open(chat, "https://x.example/b")).toBe(false);

    await chat.answer("always");

    // The other card about the site is over too.
    expect(await run(chat.approvals.open)).toEqual([]);
    expect(await open(chat, "https://x.example/c")).toBe(true);
    expect(await open(chat, "https://docs.x.example/")).toBe(false);
  });

  it("is refused with no question when nobody can answer, and follows the owner's rules", async () => {
    const chat = setup({}, STOP);

    expect(await open(chat, PAGE, false)).toBe(false);
    expect(chat.asked).toEqual([]);

    expect(await open(setup({}), PAGE, false)).toBe(true);
    expect(await open(setup({ rules: { web_fetch: "allow" } }, STOP), PAGE)).toBe(true);
    expect(await open(setup({ rules: { web_fetch: "deny" } }), PAGE)).toBe(false);
    // Farstep's own Allow for an agent that nobody answers is no yes of a person.
    expect(await open(setup({ rules: { web_fetch: "allow" } }, STOP, true), PAGE, false)).toBe(
      false,
    );
  });
});

describe("a merge that the person allowed", () => {
  const MERGE = "mcp__project__change_merge";
  const change = ThreadId.make("thr_a");

  const ask = async (chat: ReturnType<typeof setup>, repository: string, threadId = change) => {
    const merge = { threadId, repository, head: "abc", patch: null };

    await run(chat.approvals.approve(MERGE, repository, true, undefined, [merge]));

    return chat.asked.at(-1)?.approvalId ?? "";
  };

  it("answers the cards about that change only, and the agent need not call again", async () => {
    const chat = setup({});
    const card = await ask(chat, "acme/app");

    await ask(chat, "acme/docs");
    await ask(chat, "acme/other", ThreadId.make("thr_b"));

    // The first answer counts, and it can come again when it was cut off.
    expect(await run(chat.approvals.take(card, "once"))).toMatchObject({
      merges: [{ head: "abc" }],
    });
    expect(await run(chat.approvals.take(card, "deny"))).toBe("taken");
    expect(await run(chat.approvals.take(card, "once"))).toMatchObject({
      merges: [{ head: "abc" }],
    });

    await run(chat.approvals.merging(change, "acme/app", true));

    expect(chat.done.map((entry) => entry.approvalId)).toEqual([card]);
    expect(chat.turns).toHaveLength(1);
    expect(chat.turns[0]).toContain("Do not call change_merge for it again");
    expect(await run(chat.approvals.open)).toHaveLength(2);

    // The answer of the same press finds nothing left to do.
    await run(chat.approvals.answer(card, "once"));

    expect(chat.turns).toHaveLength(1);
    expect(await run(chat.approvals.take(card, "once"))).toBe("gone");
  });
});

it("gives the permission of a merge card to Farstep, and the agent need not call again", async () => {
  const chat = setup({});
  const input = '{"until":"2026-12-29T23:54:00.000Z","allPaths":true}';

  await run(chat.approvals.approve("mcp__project__merge_grant", input));

  const card = chat.asked.at(-1)?.approvalId ?? "";

  expect(await run(chat.approvals.take(card, "once"))).toMatchObject({ grant: JSON.parse(input) });

  await chat.answer("once");

  expect(chat.turns).toEqual([expect.stringContaining("Do not call merge_grant")]);
  // A yes that stays would give the permission again after the owner ended it.
  expect(chat.grants().once).toEqual([]);

  await run(chat.approvals.approve("mcp__project__merge_grant", input));

  const second = chat.asked.at(-1)?.approvalId ?? "";

  expect(await run(chat.approvals.take(second, "deny"))).toMatchObject({ grant: null });
});

it("remembers a no to changed workflow files, so that auto mode decides on none after it", async () => {
  const chat = setup({});
  const input = '{"commit":"a"}';

  await run(chat.approvals.approve(WORKFLOW_PUSH, input));
  await chat.answer("deny");

  expect(chat.grants().denied).toEqual([{ tool: WORKFLOW_PUSH, input }]);
});

const mergeOf = (threadId: ThreadId) => ({
  threadId,
  repository: "acme/app",
  head: "h",
  patch: null,
});

describe("one card for several merges", () => {
  const MERGE = "mcp__project__change_merge";
  const [a, b] = [ThreadId.make("thr_a"), ThreadId.make("thr_b")];

  it("still asks when a person merged only one of them, and is answered when both have a yes", async () => {
    const { approvals, done } = setup({});

    await run(approvals.approve(MERGE, "both", true, undefined, [mergeOf(a), mergeOf(b)]));
    await run(approvals.merging(a, "acme/app", true));

    expect(await run(approvals.open)).toHaveLength(1);

    await run(approvals.merging(b, "acme/app", true, [mergeOf(a), mergeOf(b)]));

    expect(await run(approvals.open)).toEqual([]);
    expect(done).toMatchObject([{ decision: "once" }]);
  });

  it("gives no permission when the yes does not count, and says so", async () => {
    const { approvals, asked, done, turns } = setup({});

    await run(approvals.approve(MERGE, "both", true, undefined, [mergeOf(a), mergeOf(b)]));
    await run(
      approvals.answer(asked[0]?.approvalId ?? "", "once", "", "“Search” has a new commit."),
    );

    expect(done).toHaveLength(1);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toContain("does not count: “Search” has a new commit.");
    expect((await run(approvals.approve(MERGE, "both", false))).ok).toBe(false);
  });
});

it("lets a call that had a yes reach its server one time, and for a minute", () => {
  let now = 0;
  const permits = Approvals.permits(() => now);

  permits.add("mcp__docs__page_read", '{"a":1,"b":{"c":2,"d":3}}');

  expect(permits.take("mcp__docs__page.read", '{"a":2}')).toBe(false);
  expect(permits.take("mcp__docs__page.read", '{"b":{"d":3,"c":2},"a":1}')).toBe(true);
  expect(permits.take("mcp__docs__page.read", '{"a":1,"b":{"c":2,"d":3}}')).toBe(false);

  permits.add("mcp__docs__page_read", "{}");
  now = 60_001;

  expect(permits.take("mcp__docs__page_read", "{}")).toBe(false);
});

describe("a question that something else answered", () => {
  it("closes once, and gives no permission", async () => {
    const { approvals, asked, done, setControls, turns } = setup({ rules: { bash: "ask" } });

    await run(approvals.gate("bash", "{}"));

    const id = asked[0]?.approvalId ?? "";
    const over = [{ id, done: true, how: "It is done.", tell: "Go on." }];

    await run(approvals.close(over));
    await run(approvals.close(over));

    expect(done).toMatchObject([{ approvalId: id, over: "It is done." }]);
    expect(turns).toEqual(["Go on."]);
    expect((await run(approvals.gate("bash", "{}"))).ok).toBe(false);

    await run(approvals.gate("mcp__folder__bash", '{"command":"rm -rf build"}'));
    setControls({ rules: { bash: "deny" } });
    await run(approvals.closeRuled);
    expect(await run(approvals.open)).toEqual([]);
  });
});
