/** Sample data of the session inspector, for `dev-api.ts`: a chat on a Claude plan. */
import type { ModelCall, RunCalls, ThreadInspection } from "@farstep/contract/Inspect";
import type { ThreadSummary } from "@farstep/contract/Thread";

const SECOND = 1000;

/** Claude Code gives no cost for one call. */
const call = (
  id: number,
  startedAt: number,
  seconds: number,
  tokens: Pick<ModelCall, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">,
  tools: ReadonlyArray<string>,
): ModelCall => ({
  id: `msg_${id}`,
  model: "claude-opus-5-6",
  startedAt,
  endedAt: startedAt + seconds * SECOND,
  ...tokens,
  costUsd: null,
  tools: tools.map((name, index) => ({ id: `${id}-${index}`, name })),
});

const used = (fresh: number, read: number, write: number, output: number) => ({
  inputTokens: fresh,
  cacheReadTokens: read,
  cacheWriteTokens: write,
  outputTokens: output,
});

const runsUntil = (end: number, working: boolean): ReadonlyArray<RunCalls> => {
  const second = end - 130 * SECOND;
  const first = end - 3600 * SECOND;

  return [
    {
      id: "req_2",
      source: "person",
      prompt: "Also check iOS Safari, and add a test for the download attribute.",
      startedAt: second,
      endedAt: working ? null : end,
      costUsd: working ? null : 0.31,
      dropped: 0,
      calls: [
        call(21, second + 2 * SECOND, 6, used(12, 128_400, 2100, 310), ["Read", "Grep"]),
        call(22, second + 9 * SECOND, 14, used(8, 130_500, 5400, 1240), ["Agent"]),
        {
          ...call(23, 0, 0, used(6, 0, 18_200, 0), ["Grep"]),
          model: "claude-haiku-5-5",
          startedAt: null,
          endedAt: second + 38 * SECOND,
          outputTokens: null,
          agent: "Explore",
        },
        call(24, second + 52 * SECOND, 21, used(9, 135_900, 3800, 2050), ["Edit", "Bash"]),
        {
          ...call(25, second + 101 * SECOND, 27, used(7, 139_700, 6300, 940), []),
          ...(working && { endedAt: null, outputTokens: null }),
        },
      ],
    },
    {
      id: "req_1",
      source: "route",
      prompt: "Reproduce the bug in WebKit, fix it, and open a pull request.",
      startedAt: first,
      endedAt: first + 95 * SECOND,
      costUsd: 0.84,
      dropped: 0,
      calls: [
        call(11, first + 3 * SECOND, 11, used(3100, 0, 24_600, 420), ["Bash"]),
        call(12, first + 31 * SECOND, 18, used(10, 24_600, 9800, 1630), ["Edit", "Edit"]),
        call(13, first + 70 * SECOND, 24, used(8, 34_400, 4100, 780), []),
      ],
    },
  ];
};

const item = (name: string, tokens: number) => ({ name, tokens });

const PROMPT: ThreadInspection["prompt"] = {
  sent: true,
  sections: [
    {
      key: "about",
      tokens: 1840,
      text: "You are an agent in Farstep. You work for its owner: the person who writes to you here.\n\n# Your purpose\nGet the owner's work done with as little work for them as possible.",
    },
    {
      key: "role",
      tokens: 920,
      text: "# Your role\nYou are a worker: you do one piece of work in your own thread, branch and workspace.",
    },
    {
      key: "project",
      tokens: 210,
      change: "changed",
      text: "# Project: Farstep\nThe owner's instructions for this project:\nKeep pull requests small. Run the tests before you push.",
    },
    {
      key: "memory",
      tokens: 640,
      text: "# Memory\n- The download button uses the `download` attribute.\n- CI runs WebKit on each pull request.",
    },
    { key: "files", tokens: 85, change: "added", text: "# Project files\n- brief.md" },
  ],
  unseen:
    "Claude Code adds its own prompt, its tools and the CLAUDE.md files of the project. Farstep does not get that text.",
};

export const inspectionOf = (thread: ThreadSummary): ThreadInspection => ({
  prompt: PROMPT,
  context: {
    usedTokens: thread.context?.usedTokens ?? null,
    windowTokens: thread.context?.windowTokens ?? null,
    at: thread.updatedAt,
    note: "Claude Code counted these parts.",
    parts: [
      {
        name: "Messages",
        tokens: 136_300,
        items: [
          item("Tool results", 98_200),
          item("Notes and files that Claude Code adds", 14_700),
          item("Tool calls", 12_900),
          item("Answers", 8100),
          item("Messages to the agent", 2400),
        ],
      },
      { name: "System tools", tokens: 14_200, items: [] },
      { name: "System prompt", tokens: 8300, items: [] },
      {
        name: "MCP tools",
        tokens: 6100,
        items: [item("thread_start", 900), item("work_report", 700)],
      },
      { name: "Skills", tokens: 3100, items: [item("changelog", 160)] },
    ],
  },
  runs: runsUntil(thread.updatedAt, thread.state === "Working"),
});
