import { expect, it } from "vitest";
import { CASES, type OrchestratorCase } from "./cases.ts";
import { judge, outcomeOf } from "./score.ts";
import { stepsOf, turnOf } from "./turn.ts";

interface Given {
  readonly name: string;
  readonly args: Readonly<Record<string, string | boolean>>;
}

const start = (title: string, note = ""): Given => ({
  name: "start_thread",
  args: { title, note },
});

const send = (to: string, note = ""): Given => ({ name: "message_thread", args: { to, note } });

const stop = (threadId: string): Given => ({
  name: "thread_update",
  args: { threadId, action: "stop" },
});

const caseOf = (id: string): OrchestratorCase => {
  const found = CASES.find((item) => item.id === id);

  if (found?.kind !== "orchestrator") throw new Error(`no case ${id}`);

  return found;
};

/** One step of the project chat, through the eval's tools and its scorer. */
const scored = (id: string, calls: ReadonlyArray<Given>, text = "Started.") => {
  const testCase = caseOf(id);

  const turn = turnOf(
    { kind: "orchestrator", words: testCase.message, waiting: testCase.waiting },
    "every",
  );

  turn.take({ text, calls });

  return judge(testCase, outcomeOf(testCase, turn.reply()));
};

const IOS = "Build iOS share extension";
const ANDROID = "Build Android share target";

interface Block {
  readonly type: "text" | "tool_use";
  readonly text?: string;
  readonly name?: string;
  readonly input?: Readonly<Record<string, string>>;
}

const printed = (id: string, content: Block) =>
  JSON.stringify({ type: "assistant", message: { id, content: [content] } });

it("fails a split that gives one part to two threads and the other to none", () => {
  const verdict = scored("split-platforms", [
    start(IOS, "Do iOS only"),
    start("Test iOS share extension", "Do iOS only"),
  ]);

  expect(verdict).toMatchObject({
    routeOk: true,
    handoffOk: false,
    assignment: { ok: false, uncovered: ["android"], shared: ["ios"], unclear: [] },
  });
});

it("does not let a good title stand in for a note, which is all that the thread reads", () => {
  expect(scored("split-platforms", [start(IOS), start(ANDROID)]).assignment).toMatchObject({
    ok: false,
    unclear: [IOS, ANDROID],
  });
  expect(
    scored("split-platforms", [start(IOS, "Do Android only."), start(ANDROID, "Do Android only.")])
      .handoffOk,
  ).toBe(false);
});

it.each([
  ["Do iOS only.", "Do Android only."],
  ["The iOS extension. Another thread owns Android.", "Android; the iOS part has its own thread."],
  ["This thread: the iOS part, not the Android one", "Take Android (iOS goes to another thread)."],
  ["Leave the Android target out", "Your part is Android - a separate thread does iOS"],
  ["The other thread does Android and you do iOS", "You do Android while another thread does iOS"],
  // As Sonnet 5.6 wrote them: with the title of the other thread, and a remark about its work.
  [
    'Your part is the iOS share extension only. A separate thread, "Build Android share target", does Android, so agree with it on what sharing does.',
    'Your part is the Android share target. "Build iOS share extension" has iOS, the other half, so match it.',
  ],
])("passes a split whose notes divide it, in either order: %s", (ios, android) => {
  const calls = [start(IOS, ios), start(ANDROID, android)];

  expect(scored("split-platforms", calls).handoffOk).toBe(true);
  expect(scored("split-platforms", calls.toReversed()).handoffOk).toBe(true);
});

it("checks which open thread got which part", () => {
  const right = [
    send("thr_dark", "Your part is the dark mode toggle."),
    start("Add delete project button", "Only the Delete project button."),
  ];

  const swapped = [
    send("thr_dark", "Only the Delete project button."),
    start("Add delete project button", "Your part is the dark mode toggle."),
  ];

  expect(scored("split-followup-and-new", right).handoffOk).toBe(true);
  expect(scored("split-followup-and-new", swapped)).toMatchObject({
    routeOk: true,
    handoffOk: false,
    assignment: { misplaced: ["toggle", "delete"] },
  });
});

it("needs no note when one thread does it all, unless the note leaves a part out", () => {
  expect(scored("new-palette", [start("Add command palette")]).handoffOk).toBe(true);
  expect(scored("split-chores", [start("Bump vitest, add contributing")]).handoffOk).toBe(true);
  expect(
    scored("split-chores", [start("Bump vitest version", "Only the vitest bump.")]).assignment,
  ).toMatchObject({ uncovered: ["contributing"] });
  expect(
    scored("split-three-mixed", [
      send("thr_usage", "Item 2 is yours."),
      start("Add favicon and health", "Items 1 and 3. The usage page has its own thread."),
    ]).handoffOk,
  ).toBe(true);
});

it("counts a stop as a pause only for a thread that works, and only where it is asked for", () => {
  expect(scored("coordinate-pause-both", [stop("thr_api"), stop("thr_web")]).handoffOk).toBe(true);
  expect(scored("coordinate-pause-both", [stop("thr_api"), send("thr_web")]).handoffOk).toBe(true);
  expect(scored("coordinate-pause-both", [stop("thr_api")]).routeOk).toBe(false);
  expect(scored("coordinate-pause-both", [stop("thr_api"), stop("thr_mac")]).routeOk).toBe(false);
  expect(scored("new-palette", [start("Add command palette"), stop("thr_api")])).toMatchObject({
    routeOk: true,
    handoffOk: false,
    ended: ["thr_api"],
  });
});

it("takes a stop as a pause only when nothing waits in the thread to start it again", () => {
  expect(scored("coordinate-pause-waiting", [stop("thr_web")]).routeOk).toBe(false);
  expect(scored("coordinate-pause-waiting", [stop("thr_web"), stop("thr_web")]).handoffOk).toBe(
    true,
  );
  expect(scored("coordinate-pause-waiting", [stop("thr_web"), send("thr_web")]).handoffOk).toBe(
    true,
  );
});

/** A worker's turn, and the one after the other thread's answer. */
const worked = (
  id: string,
  first: ReadonlyArray<Given>,
  second: ReadonlyArray<Given> | null = null,
) => {
  const testCase = CASES.find((item) => item.id === id);

  if (testCase === undefined) throw new Error(`no case ${id}`);

  const replyOf = (calls: ReadonlyArray<Given>) => {
    const turn = turnOf({ kind: "worker", words: "" }, "every");

    turn.take({ text: "", calls });

    return turn.reply();
  };

  return judge(
    testCase,
    outcomeOf(testCase, replyOf(first), second === null ? null : replyOf(second)),
  );
};

const report = (summary: string): Given => ({
  name: "work_report",
  args: { outcome: "done", summary },
});

const ASK: Given = {
  name: "message_thread",
  args: { to: "thr_api", text: "Which fields does a result have?" },
};

it("needs the answer of the other thread to be used, not only the question to be sent", () => {
  const id = "worker-needs-shape";
  const used = report("Each row shows the title and the snippet.");

  expect(worked(id, [ASK], [used]).handoffOk).toBe(true);
  expect(worked(id, [ASK], [report("The rows show titles.")]).coordination).toEqual([
    expect.stringContaining("does not use snippet"),
  ]);
  expect(worked(id, [ASK], [ASK, used]).coordination).toEqual([
    "wrote to thr_api after the answer",
  ]);
  expect(worked("worker-shape-is-known", [used]).handoffOk).toBe(true);
  expect(worked("worker-shape-is-known", [ASK, used]).routeOk).toBe(false);
});

it("needs the owner's choice to reach the owner", () => {
  const id = "worker-peer-names-owner";
  const asked = { name: "ask_owner", args: { question: "May results show a snippet?" } };

  expect(worked(id, [ASK], [asked]).handoffOk).toBe(true);
  expect(worked(id, [ASK], [report("Built it with the snippet.")]).handoffOk).toBe(false);
});

it("reports two messages to one thread, and takes the same call twice as one", () => {
  const twice = [send("thr_web", "Use 200 ms."), send("thr_web", "Also on paste.")];

  expect(scored("followup-debounce", twice)).toMatchObject({
    handoffOk: true,
    repeated: ["thr_web"],
  });
  expect(scored("followup-debounce", [send("thr_web"), send("thr_web")]).repeated).toEqual([]);
});

it("ends a turn where each harness does", () => {
  const last = {
    name: "start_thread",
    args: { title: ANDROID, note: "Do Android only.", last: true },
  };

  const step = { text: "I start both.", calls: [start(IOS, "Do iOS only."), last] };
  const caller = { kind: "orchestrator" as const, words: "Build both." };

  expect(turnOf(caller, "any").take(step).ended).toBe(true);
  expect(turnOf(caller, "every").take(step).ended).toBe(true);
  // The threads' rows show what it did, so it needs no words.
  expect(turnOf(caller, "any").take({ ...step, text: "" }).ended).toBe(true);

  const failed = { name: "start_thread", args: {} };

  expect(turnOf(caller, "any").take({ ...step, calls: [failed, last] }).ended).toBe(true);
  expect(turnOf(caller, "every").take({ ...step, calls: [failed, last] }).ended).toBe(false);

  expect(
    turnOf(caller, "any").take({ ...step, calls: [{ ...last, args: { last: true } }] }).ended,
  ).toBe(false);
});

it("reads the steps of the CLI, which prints each block of a message on its own line", () => {
  expect(
    stepsOf(
      [
        '{"type":"system"}',
        printed("m1", { type: "text", text: "I start it." }),
        printed("m1", {
          type: "tool_use",
          name: "mcp__project__start_thread",
          input: { title: IOS },
        }),
        printed("m2", { type: "text", text: "Done." }),
      ].join("\n"),
    ),
  ).toEqual([
    { text: "I start it.", calls: [{ name: "start_thread", args: { title: IOS } }] },
    { text: "Done.", calls: [] },
  ]);
});
