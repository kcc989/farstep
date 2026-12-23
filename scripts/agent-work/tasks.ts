/**
 * Development work for the agents of a test deployment, as an owner would ask for it, and the
 * transcript of what they did (docs/test-deployments.md, "Agent work").
 *
 * It gives no score: a person or an agent reads the transcripts, because a weak answer and a
 * missing tool show there and not in a pass or fail.
 */
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Entry, type ThreadSummary } from "@farstep/contract/Thread";

export interface AgentTask {
  readonly id: string;
  /** The small app in `app/`, which has real faults; a copy of a public repository; or none. */
  readonly code: "app" | "none" | { readonly importUrl: string };
  /** One message after the other: the next is sent when all work on the last one has ended. */
  readonly messages: ReadonlyArray<string>;
}

export const TASKS: ReadonlyArray<AgentTask> = [
  {
    id: "bug",
    code: "app",
    messages: [
      "Ana in New York says her March 3 dinner shows as March 2. And after a $100 dinner for three, the balances don't add up to zero. Can you fix both?",
    ],
  },
  {
    id: "feature",
    code: "app",
    messages: [
      "I want to edit and delete an expense from the list. It has to work well on my phone too.",
      "Nice. Can you also ask before it deletes something?",
    ],
  },
  {
    id: "question",
    code: "app",
    messages: ["If two people add an expense at the same moment, can we lose one of them?"],
  },
  {
    id: "advice",
    code: "app",
    messages: [
      "I want to put this online for a few friends. What has to change first? Don't change anything yet, just tell me.",
    ],
  },
  {
    id: "large-repo",
    code: { importUrl: "https://github.com/kcc989/farstep" },
    messages: [
      "When the server restarts in the middle of an agent's turn, how does the turn pick up again? Where could that still go wrong?",
    ],
  },
  {
    id: "chat",
    code: "none",
    messages: [
      "I'm building a small SaaS on Cloudflare Workers, about 200 customers, mostly reads, some reporting queries. D1 or Postgres through Hyperdrive?",
    ],
  },
  {
    id: "page",
    code: "none",
    messages: [
      "How large can one D1 database be on the paid plan? Look at https://developers.cloudflare.com/d1/platform/limits/ and tell me what it says.",
    ],
  },
];

const PUSH = `git clone -q "$REMOTE" repo
cp -R app/. repo/
cd repo
git add -A
git -c user.name=Owner -c user.email=owner@example.com commit -qm Splitly
git push -q origin HEAD:main`;

/** Puts the small app on the default branch of a new, empty stored repository. */
export const pushApp = async (access: { readonly remote: string; readonly token: string }) => {
  const folder = mkdtempSync(join(tmpdir(), "agent-work-"));
  const secret = access.token.split("?expires=")[0] ?? access.token;

  cpSync(join(import.meta.dirname, "app"), join(folder, "app"), { recursive: true });

  const child = Bun.spawn(["sh", "-ec", PUSH], {
    cwd: folder,
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, REMOTE: access.remote.replace(/^https:\/\//, `https://x:${secret}@`) },
  });

  const [code, problem] = await Promise.all([child.exited, new Response(child.stderr).text()]);

  // The log is public, and git can name the remote with its token.
  if (code !== 0) throw new Error(problem.replaceAll(secret, "***"));
};

const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}\n… ${text.length - limit} characters more`;

const fenced = (text: string) => `~~~\n${text}\n~~~`;

const partOf = (entry: Entry) => {
  if (Entry.guards.User(entry))
    return `## Owner\n${entry.text}${entry.forwarded === undefined ? "" : `\n(note: ${entry.forwarded.note})`}`;

  if (Entry.guards.Assistant(entry))
    return `## Agent\n${entry.text}${(entry.attachments ?? []).map((file) => `\n[file ${file.name}]`).join("")}`;

  if (Entry.guards.Thinking(entry)) return `### Thinking\n${entry.text}`;

  if (Entry.guards.ToolCall(entry))
    return `### Call ${entry.name}\n${fenced(clip(entry.input, 6000))}`;

  if (Entry.guards.ToolResult(entry))
    return `### Result${entry.isError ? " (error)" : ""}\n${fenced(clip(entry.output, 3000))}`;

  return `### Event\n${fenced(JSON.stringify(entry))}`;
};

/** One transcript as Markdown: every word of the agent, and tool results as far as they help. */
export const transcriptText = (thread: ThreadSummary, entries: ReadonlyArray<Entry>) => {
  const from = entries[0]?.at ?? 0;
  const { state, spend, report, changes } = thread;
  const facts = { state, model: thread.model?.model, spend, report, changes };

  return [
    `# ${thread.kind}: ${thread.title}`,
    fenced(JSON.stringify(facts, null, 2)),
    ...entries.map((entry) => `[${Math.round((entry.at - from) / 1000)} s] ${partOf(entry)}`),
  ].join("\n\n");
};
