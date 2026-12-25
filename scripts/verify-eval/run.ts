/** One change, checked by the verifier's own prompt and rules in a machine without a network. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ThreadId } from "@farstep/contract/Ids";
import { type Proof, VERIFIER } from "@farstep/contract/ReviewAgent";
import * as Schema from "effect/Schema";
import * as Acceptance from "../../packages/server/src/lib/Acceptance.ts";
import { quote } from "../../packages/server/src/lib/Box.ts";
import * as CheckPlan from "../../packages/server/src/lib/CheckPlan.ts";
import * as Prompts from "../../packages/server/src/lib/Prompt.ts";
import * as ReviewAgents from "../../packages/server/src/lib/ReviewAgents.ts";
import * as WorkspaceTools from "../../packages/server/src/lib/WorkspaceTools.ts";
import type { Case, Edit } from "./cases.ts";
import { ask, type Message, MODEL, type Tool } from "./model.ts";

const MAX_STEPS = 120;

const REPO = join(import.meta.dirname, "../..");
const CHROME = process.env["FARSTEP_CHROME"] ?? "/opt/pw-browsers/chromium";

export interface Outcome {
  readonly proof: ReadonlyArray<Proof> | null;
  /** The check plan before the wide run, when the run has one. */
  readonly plan: CheckPlan.Kept;
  readonly steps: number;
  readonly seconds: number;
  readonly usd: number;
  readonly transcript: string;
}

/* ---------- The machine ---------- */

const ENV = {
  HOME: "/tmp/home",
  PATH: `/opt/farstep/bin:${dirname(process.execPath)}:${dirname(process.env["NODE"] ?? Bun.which("node") ?? "/usr/bin/node")}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  FARSTEP_CHROME: CHROME,
  LANG: "C.UTF-8",
};

/** Its own files under /workspace and /tmp, its own processes, and only the loopback network. */
export const machine = async (folder: string) => {
  for (const path of ["/workspace", "/opt/farstep"]) mkdirSync(path, { recursive: true });

  for (const path of ["workspace", "tmp/home"]) mkdirSync(join(folder, path), { recursive: true });

  const child = Bun.spawn(
    [
      "unshare",
      "--mount",
      "--net",
      "--pid",
      "--fork",
      "--kill-child",
      "sh",
      "-ec",
      `ip link set lo up 2>/dev/null || python3 -c 'import fcntl,socket,struct; s=socket.socket(); fcntl.ioctl(s, 0x8914, struct.pack("16sh", b"lo", 1))'
mount --bind ${quote(join(REPO, "packages/server/workspace"))} /opt/farstep
mount --bind ${quote(join(folder, "workspace"))} /workspace
mount --bind ${quote(join(folder, "tmp"))} /tmp
mount -t proc proc /proc
echo ready
exec sleep infinity`,
    ],
    { env: ENV, stdio: ["ignore", "pipe", "inherit"] },
  );

  await child.stdout.getReader().read();

  const inside = Bun.spawnSync(["pgrep", "-P", String(child.pid)])
    .stdout.toString()
    .trim();

  const sh = async (script: string, cwd = "/workspace") => {
    const run = Bun.spawn(
      ["nsenter", "-t", inside, "-m", "-n", "-p", "sh", "-c", `cd ${quote(cwd)} && ${script}`],
      { env: ENV, stdio: ["ignore", "pipe", "pipe"] },
    );

    const [output, problem, exitCode] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);

    return { exitCode, output, problem };
  };

  return { sh, stop: () => child.kill("SIGKILL") };
};

const appOf = (app: string) =>
  app === "splitly" ? join(REPO, "scripts/agent-work/app") : join(import.meta.dirname, app);

/** This repository as it is committed. Its packages are links, because there is no network. */
const copyRepository = (code: string) => {
  const out = Bun.spawnSync(
    [
      "sh",
      "-ec",
      `mkdir -p ${quote(code)}
git archive HEAD | tar -x -C ${quote(code)}
for path in node_modules packages/*/node_modules; do cp -al "$path" ${quote(code)}/"$path"; done`,
    ],
    { cwd: REPO },
  );

  if (out.exitCode !== 0) throw new Error(`copy: ${out.stderr.toString()}`);
};

/** The app on the default branch, and the author's branch with the change. */
const prepare = (item: Case, folder: string) => {
  const code = join(folder, "workspace", item.app);

  const git = (...args: ReadonlyArray<string>) => {
    const out = Bun.spawnSync(
      ["git", "-c", "user.name=Author", "-c", "user.email=author@example.com", ...args],
      { cwd: code, env: { ...ENV, HOME: folder } },
    );

    if (out.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr.toString()}`);

    return out.stdout.toString().trim();
  };

  const write = (path: string, edit: Edit) => {
    const text = Schema.is(Schema.String)(edit)
      ? edit
      : edit.reduce(
          (from, [old, next]) => {
            if (!from.includes(old)) throw new Error(`${item.id}: ${path} has no text "${old}"`);

            return from.replace(old, () => next);
          },
          readFileSync(join(code, path), "utf8"),
        );

    mkdirSync(dirname(join(code, path)), { recursive: true });
    writeFileSync(join(code, path), text);
  };

  if (item.app === "farstep") copyRepository(code);
  else cpSync(appOf(item.app), code, { recursive: true });

  for (const [path, edit] of Object.entries(item.before ?? {})) write(path, edit);

  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "The app");
  git("checkout", "-qb", "change");

  for (const [path, edit] of Object.entries(item.change)) write(path, edit);

  git("add", "-A");
  git("commit", "-qm", "Do the task");

  const head = git("rev-parse", "HEAD");

  git("checkout", "-q", "main");
  git("clone", "-q", "--bare", code, join(folder, "workspace/origin.git"));
  git("remote", "add", "origin", "/workspace/origin.git");

  return head;
};

/* ---------- The verifier ---------- */

export const object = (
  properties: Readonly<Record<string, Schema.Json>>,
  required: Array<string>,
) => ({
  type: "object",
  properties,
  required,
});

export const READ_TOOL: Tool = {
  name: "read",
  description:
    "Read a file from the workspace. Text comes with line numbers, which are not part of the file; a folder gives its names; a long file comes in parts, so give offset (the first line) and limit to read on. A picture (png, jpg, gif, webp), such as a screenshot, is shown to you.",
  inputSchema: object(
    { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } },
    ["path"],
  ),
};

/** The tools of a verifier in Farstep, with the words that a model gets there. */
const TOOLS: ReadonlyArray<Tool> = [
  {
    name: "bash",
    description:
      'Run a bash command in the workspace. Each call is a new shell that starts in the same folder. Returns the exit code and the output. It stops after timeout_seconds (300 when not given). Start a server or a watcher in the background with "&"; it keeps running for later calls.',
    inputSchema: object({ command: { type: "string" }, timeout_seconds: { type: "number" } }, [
      "command",
    ]),
  },
  READ_TOOL,
  {
    name: "preview_read",
    description:
      "Read where the commit that you check runs as a real deployment with test keys, or why it does not.",
    inputSchema: object({}, []),
  },
  {
    ...Acceptance.TOOL,
    inputSchema: Schema.decodeUnknownSync(Schema.Json)(Acceptance.TOOL.inputSchema),
  },
];

/** The two more that it gets when it tries a check plan. */
const PLAN_TOOLS: ReadonlyArray<Tool> = CheckPlan.TOOLS.map((tool) => ({
  ...tool,
  inputSchema: Schema.decodeUnknownSync(Schema.Json)(tool.inputSchema),
}));

const Bash = Schema.fromJsonString(
  Schema.Struct({ command: Schema.String, timeout_seconds: Schema.optional(Schema.Number) }),
);

export const Read = Schema.fromJsonString(
  Schema.Struct({
    path: Schema.String,
    offset: Schema.optional(Schema.Number),
    limit: Schema.optional(Schema.Number),
  }),
);

export const run = async (item: Case, wanted: string, withPlan = false): Promise<Outcome> => {
  const folder = mkdtempSync(join(tmpdir(), "verify-eval-"));
  const head = prepare(item, folder);
  const { sh, stop } = await machine(folder);

  const clean = () => {
    stop();
    rmSync(folder, { recursive: true, force: true });
  };

  // A run that is stopped leaves no machine behind.
  process.once("exit", clean);

  const model = wanted === "" ? MODEL : wanted;
  const started = Date.now();
  const lines: Array<string> = [];
  let usd = 0;
  let steps = 0;
  let plan = CheckPlan.fresh("run");

  /** Keep what came of a call about the plan, and give what the verifier reads. */
  const planned = ({ kept, problem }: CheckPlan.Step) => {
    plan = kept;

    return problem ?? "It is taken. Go on.";
  };

  const end = (proof: Outcome["proof"]): Outcome => ({
    proof,
    plan,
    steps,
    usd,
    seconds: (Date.now() - started) / 1000,
    transcript: lines.join("\n\n"),
  });

  try {
    const out = await sh(
      ReviewAgents.checkout(
        {
          repository: {
            slug: `owner/${item.app}`,
            defaultBranch: "main",
          },
          threadId: ThreadId.make("thr_author"),
          branch: "change",
          pull: null,
          head,
          previous: null,
          runs: true,
        },
        item.app,
        "echo main",
      ),
    );

    if (out.exitCode !== 0) throw new Error(`checkout: ${out.problem}`);

    const scenarios = Acceptance.scenariosOf(out.output);
    const facts = Acceptance.factsOf(out.output);

    await sh(
      `printf %s ${quote(Acceptance.listText(scenarios))} > ${ReviewAgents.REVIEW_DIR}/scenarios.md`,
    );

    const stored: ReviewAgents.Stored = {
      id: "review",
      agentId: VERIFIER.id,
      agentName: VERIFIER.name,
      threadId: ThreadId.make("thr_author"),
      reviewerId: ThreadId.make("thr_verifier"),
      repository: `owner/${item.app}`,
      head,
      state: "running",
      summary: "",
      problem: null,
      findings: [],
      rounds: 0,
      startedAt: started,
      endedAt: null,
      patch: null,
      asked: null,
      answered: false,
      submitted: false,
      gaveUp: false,
      starts: 1,
      plan: withPlan,
    };

    const request = ReviewAgents.runRequest(stored, {
      dir: item.app,
      task: item.task,
      later: null,
      title: item.task.slice(0, 60),
      answer: null,
      previous: null,
      cutShort: false,
    });

    const system = Prompts.render(
      Prompts.sections({ kind: "reviewer", runs: true, model, workspace: true, now: new Date() }, [
        { key: "role", text: ReviewAgents.role(VERIFIER) },
        { key: "project", text: `# Project: ${item.app}` },
      ]),
    );

    const messages: Array<Message> = [
      { role: "system", content: system },
      { role: "user", content: request },
    ];

    lines.push(`## Request\n${request}`);

    const session = crypto.randomUUID();

    while (steps < MAX_STEPS) {
      steps += 1;

      const reply = await ask(
        model,
        messages,
        withPlan ? [...TOOLS, ...PLAN_TOOLS] : TOOLS,
        session,
      );

      usd += reply.usd;
      messages.push({
        role: "assistant",
        content: reply.text,
        reasoning_content: reply.thinking,
        tool_calls: reply.calls.map((call) => ({ ...call, type: "function" })),
      });
      lines.push(
        `## Verifier\n${reply.thinking === "" ? "" : `> ${reply.thinking}\n\n`}${reply.text}`,
      );

      if (reply.calls.length === 0) return end(null);

      const pictures: Array<Schema.Json> = [];

      for (const call of reply.calls) {
        const { name, arguments: input } = call.function;
        let answer = "";

        try {
          if (name === "bash") {
            const given = Schema.decodeUnknownSync(Bash)(input);

            const done = await sh(
              WorkspaceTools.commandScript(
                crypto.randomUUID(),
                given.command,
                given.timeout_seconds,
              ),
            );

            answer = WorkspaceTools.commandText(done, given.timeout_seconds);
          } else if (name === "read") {
            const given = Schema.decodeUnknownSync(Read)(input);
            const type = WorkspaceTools.imageTypeOf(given.path);

            if (type === null)
              answer = (await sh(WorkspaceTools.readScript(given.path, given.offset, given.limit)))
                .output;
            else {
              const data = (await sh(WorkspaceTools.imageScript(given.path))).output.trim();

              answer = "The picture follows.";
              pictures.push({
                type: "image_url",
                image_url: { url: `data:${type};base64,${data}` },
              });
            }
          } else if (name === "preview_read")
            answer = "This project deploys no previews. Use the checkout.";
          else if (name === Acceptance.PROOF_TOOL) {
            const given = Schema.decodeUnknownSync(Schema.fromJsonString(Acceptance.Submission))(
              input,
            );

            const problem =
              (withPlan ? CheckPlan.proofProblem(plan, given) : null) ??
              Acceptance.submissionProblem(scenarios, given, facts.files);

            if (problem === null) {
              lines.push(`## Result\n~~~json\n${JSON.stringify(given, null, 2)}\n~~~`);

              return end(given.scenarios.map((one) => Acceptance.proofOf(scenarios, one, [])));
            }

            answer = problem;
          } else if (withPlan && name === CheckPlan.PLAN_TOOL) {
            const given = Schema.decodeUnknownSync(Schema.fromJsonString(CheckPlan.Plan))(input);

            answer = planned(CheckPlan.takePlan(plan, given, facts.files, null));
          } else if (withPlan && name === CheckPlan.RESULT_TOOL) {
            const given = Schema.decodeUnknownSync(Schema.fromJsonString(CheckPlan.Results))(input);

            answer = planned(CheckPlan.takeResults(plan, given, Date.now()));
          } else answer = `There is no tool ${name}.`;
        } catch (error) {
          answer = `Not accepted: ${String(error)}`;
        }

        lines.push(`### ${name}\n~~~\n${input}\n~~~\n~~~\n${answer.slice(0, 4000)}\n~~~`);
        messages.push({ role: "tool", tool_call_id: call.id, content: answer });
      }

      if (pictures.length > 0) messages.push({ role: "user", content: pictures });
    }

    return end(null);
  } finally {
    clean();
    process.off("exit", clean);
  }
};
