// A model with a script, for Claude Code in a workspace. The checks `background`, `context`, `journey`, `threads` and `types` of
// scripts/acceptance.ts give it to Node in NODE_OPTIONS, because a project chat runs no setup script. So
// it runs in the process that keeps Claude Code open, and comes back with a workspace that stopped.
// "LEAVE <seconds>" leaves a command in the background, and "HOLD <seconds>" waits for one. "SAY <word>" gets the answer ANSWER-<word>.
// "LOOK <word>" says where the request has that word, and "SEARCH <word>" what `search_history` finds.
// "TYPES" writes TypeScript files with an error, and says of which ones the agent heard and how much memory was left.
// "HAND parts" starts five threads: one gets an error of the model, two wait, and two fill their context.
// "HAND <number>" starts that many threads, which all wait.
// "JOURNEY" starts one thread that asks for a color, makes a change with it and reports; then the chat asks for the merge.
"use strict";

const http = process.getBuiltinModule("node:http");

const text = (said) => ({ type: "text", text: said });

let calls = 0;

const tool = (name, input) => ({
  type: "tool_use",
  id: `toolu_${name}_${Date.now()}_${(calls += 1)}`,
  name,
  input,
});

const bash = (command, background) =>
  tool("Bash", {
    command,
    description: "Wait",
    run_in_background: background,
    // Claude Code stops a command in the background after 10 minutes when it gets no time.
    timeout: background ? 7_200_000 : 120_000,
  });

const report = (input) => tool("mcp__project__work_report", input);

/** At this size a thread hears that its context is full. */
const FULL = 352_000;

const PARTS = ["CRASH one", "WAIT two", "WAIT three", "FULL four", "ROOM five"];

const partsOf = (word) =>
  /^\d+$/.test(word)
    ? Array.from({ length: Number(word) }, (_, index) => `WAIT part${index + 1}`)
    : PARTS;

/** What the threads of "HAND" do, or null. */
const inThread = (heard, asked) => {
  const has = (word) => JSON.stringify(asked.messages).includes(word);
  const waited = /WAITED-(\w+)/.exec(heard);

  if (heard.includes("News of your threads")) return [text("NOTED")];

  if (heard.includes("Started the thread")) return [text("STARTED")];

  // Two threads fill their context. The second has room again when it reports, as after a summary.
  const word = has("ROOM five") ? "five" : "four";

  if (heard.includes("<context-full>"))
    return [report({ outcome: "blocked", summary: "Half is done.", left: `NEXT ${word}` })];

  if (heard.includes("Go on with what is left"))
    return [
      report({
        outcome: "done",
        summary: `ENDED-${word} memory=${has("REMEMBERED-77")} left=${has(`NEXT ${word}`)} same=${asked.messages.some(({ role }) => role === "assistant")}`,
      }),
    ];

  if (heard.includes("OLDTOOL-42")) return [bash("sleep 4; echo OLDTOOL-$((40+2))", false)];

  if (waited !== null)
    return [
      report({ outcome: "done", summary: `ENDED-${waited[1]} memory=${has("REMEMBERED-77")}` }),
    ];

  const [, does, name] = [...heard.matchAll(/\b(HAND|WAIT|FULL|ROOM) (\w+)/g)].at(-1) ?? [];

  if (does === "HAND")
    return partsOf(name).map((note) =>
      tool("mcp__project__start_thread", { title: `Do ${note}`, note }),
    );

  if (does === "WAIT") return [bash(`sleep 25; echo WAITED-${name}`, false)];

  if (does === "FULL" || does === "ROOM") return [bash("echo OLDTOOL-$((40+2))", false)];

  return null;
};

/** Where the request has the word: in what the agent starts with, or in the turns before this one. */
const look = (word, { messages, system }) => {
  const blocks = messages
    .filter(({ role }) => role === "user")
    .flatMap(({ content }) => (Array.isArray(content) ? content : [text(content)]));

  const turns = JSON.stringify(blocks).replaceAll(`LOOK ${word}`, "").includes(word);
  const marked = blocks.find((block) => block.cache_control !== undefined)?.cache_control.ttl;

  return `LOOKED start=${JSON.stringify(system ?? "").includes(word)} turns=${turns} marked=${marked ?? "no"} blocks=${blocks.length}`;
};

const LAB = "/tmp/types";

const write = (path) =>
  tool("Write", { file_path: path, content: 'export const a: number = "x";\n' });

const long = (command) => tool("Bash", { command, description: "Prepare", timeout: 600_000 });

/** One call a step. The thread's repository is the large project, and the last step waits for its full check. */
const TYPES = [
  () =>
    long(
      `mkdir -p ${LAB}/small ${LAB}/plain; cd ${LAB}/small; echo '{"compilerOptions":{"strict":true,"types":[]}}' > tsconfig.json; cp tsconfig.json ../plain; npm init -y > /dev/null; npm install typescript@7 2>&1 | tail -n 2`,
    ),
  () => write(`${LAB}/small/a.ts`),
  () => write(`${LAB}/plain/a.ts`),
  () => long("npm install -g bun@1.4.4 2>&1 | tail -n 1"),
  () => long("bun install 2>&1 | tail -n 2"),
  () => write(`${process.cwd()}/packages/server/src/alone.ts`),
  () =>
    long(
      `(while sleep 0.2; do sed -n "s/MemAvailable: *//p" /proc/meminfo; done > ${LAB}/free 2>&1 &) ; (sh -c 'node_modules/.bin/tsc --noEmit -p .; echo "ended $?"' > ${LAB}/full 2>&1 &) ; sleep 3; echo STARTED`,
    ),
  () => write(`${process.cwd()}/packages/server/src/beside.ts`),
  () =>
    long(
      `until grep -q ended ${LAB}/full; do sleep 1; done; echo "MEMORY total=$(sed -n 's/MemTotal: *//p' /proc/meminfo) least=$(sort -n ${LAB}/free | head -n 1) full=$(tail -n 1 ${LAB}/full) errors=$(grep -c TS2322 ${LAB}/full)."`,
    ),
];

/** The next step of "TYPES", or what came of all; null when nobody asked for it. */
const types = (messages) => {
  const all = messages.flatMap(({ content }) =>
    Array.isArray(content) ? content : [text(content)],
  );

  if (!all.some((block) => /\bTYPES\b/.test(block.text ?? ""))) return null;

  const step = TYPES[all.filter((block) => block.type === "tool_use").length];

  if (step !== undefined) return [step()];

  const said = JSON.stringify(messages);

  const heard = ["small/a", "plain/a", "server/src/alone", "server/src/beside"].map(
    (name) => `${name}=${new RegExp(`TypeScript finds 1 error in [^ ]*${name}\\.ts`).test(said)}`,
  );

  return [text(`TYPED ${heard.join(" ")} ${/MEMORY total=\d[^.]*/.exec(said)?.[0]}`)];
};

/** Checks that read what the thread wrote, and a deploy that says it at its address. */
const JOURNEY_ACTIONS = `export default {
  checks: { on: "push", run: async (ci) => { await ci.runner({ name: "test", command: "grep -qxE 'red|blue' color.txt" }); } },
  deploy: { on: "merge", run: async (ci) => { await ci.runner({ name: "ship", command: "echo https://$(cat color.txt)-journey.example.workers.dev", deploy: true }); } },
};
`;

const file = (path, content) => tool("Write", { file_path: `${process.cwd()}/${path}`, content });

const saidIn = (blocks) => blocks.map((block) => block.text ?? "").join("\n");

const usedIn = (blocks) =>
  blocks.flatMap((block) => (block.type === "tool_use" ? [block.name] : []));

/** The next step of "JOURNEY", in the thread or in the project chat; null when nobody asked for it. */
const journey = (messages) => {
  const all = messages.flatMap(({ content }) =>
    Array.isArray(content) ? content : [text(content)],
  );

  if (!saidIn(all).includes("JOURNEY")) return null;

  const news = all.findLastIndex((block) => block.text?.includes("News of your threads"));

  // The project chat can read its own note again, so the word alone does not tell a thread.
  if (news === -1 && saidIn(all).includes("<project-chat-note>\nJOURNEY-THREAD")) {
    const asked = all.findIndex((block) => block.name === "mcp__project__ask_owner");

    if (asked === -1)
      return [
        tool("mcp__project__ask_owner", {
          question: "Which color must the app have?",
          options: [{ label: "Use blue", recommended: true }, { label: "Use red" }],
        }),
      ];

    const used = usedIn(all.slice(asked + 1));

    if (used.includes("mcp__project__work_report")) return [text("REPORTED")];

    if (used.includes("Bash"))
      return [report({ outcome: "done", summary: "The app has its color." })];

    const color = /Use (red|blue)/.exec(saidIn(all.slice(asked + 1)))?.[1];

    if (color === undefined) return [text("ASKED")];

    return [
      file("color.txt", `${color}\n`),
      file(".farstep/ci.ts", JOURNEY_ACTIONS),
      bash("git add -A && git commit -qm 'Give the app a color' && git log --oneline -1", false),
    ];
  }

  if (news === -1 && usedIn(all).length === 0 && !saidIn(all).includes("JOURNEY-THREAD"))
    return [
      tool("mcp__project__start_thread", { title: "Give the app a color", note: "JOURNEY-THREAD" }),
    ];

  // The first news says that the thread waits for an answer, and the next that its change is ready.
  if (news === -1 || !all[news].text.includes("Its checks passed.")) return [text("NOTED")];

  const since = usedIn(all.slice(news));

  // Claude Code does not have this tool from the start.
  if (since.length === 0)
    return [tool("ToolSearch", { query: "select:mcp__project__change_merge" })];

  if (!since.includes("mcp__project__change_merge"))
    return [
      tool("mcp__project__change_merge", {
        change: /Thread "[^"]*" \((thr_\w+)\)/.exec(all[news].text)?.[1],
      }),
    ];

  return [text("NOTED")];
};

/** What the model says to all that came after its last words. */
const answer = (asked) => {
  const { messages } = asked;
  const walked = journey(messages);

  if (walked !== null) return walked;

  const typed = types(messages);

  if (typed !== null) return typed;

  const from = messages.findLastIndex(({ role }) => role === "assistant") + 1;

  const heard = messages
    .slice(from)
    .flatMap(({ content }) => (Array.isArray(content) ? content : [text(content)]))
    .map((block) => block.text ?? JSON.stringify(block.content ?? ""))
    .join("\n");

  const found = messages
    .slice(from)
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .find((block) => block.tool_use_id?.includes("search_history"));

  if (found !== undefined) return [text(`SEARCHED ${JSON.stringify(found.content)}`)];

  const last = [...heard.matchAll(/\b(SAY|LOOK|SEARCH) (\w+)/g)].at(-1);

  if (last?.[1] === "LOOK") return [text(look(last[2], asked))];

  if (last?.[1] === "SEARCH") return [tool("mcp__project__search_history", { query: last[2] })];

  const threads = last === undefined ? inThread(heard, asked) : null;

  if (threads !== null) return threads;

  const say = [...heard.matchAll(/\bSAY (\w+)/g)].at(-1);
  const leave = [...heard.matchAll(/\bLEAVE (\d+)/g)].at(-1);

  if (say !== undefined) return [text(`ANSWER-${say[1]}`)];

  if (heard.includes("STEP-DONE")) return [text("WORK-DONE")];

  if (heard.includes("<status>completed</status>"))
    return [text("WENT-ON"), bash("sleep 8; echo STEP-DONE", false)];

  if (leave !== undefined) return [bash(`sleep ${leave[1]}`, true)];

  const hold = [...heard.matchAll(/\bHOLD (\d+)/g)].at(-1);

  if (hold !== undefined) return [bash(`sleep ${hold[1]}`, false)];

  return [text("LEFT-RUNNING")];
};

const events = (blocks) => {
  const full = blocks.some(
    ({ input }) => input?.command?.includes("OLDTOOL") || input?.left === "NEXT four",
  );

  const usage = { input_tokens: full ? FULL : 10, output_tokens: 5 };

  const message = {
    id: `msg_${Date.now()}`,
    type: "message",
    role: "assistant",
    model: "stand-in",
  };

  return [
    { type: "message_start", message: { ...message, content: [], stop_reason: null, usage } },
    ...blocks.flatMap((block, index) => [
      {
        type: "content_block_start",
        index,
        content_block: block.type === "text" ? text("") : { ...block, input: {} },
      },
      {
        type: "content_block_delta",
        index,
        delta:
          block.type === "text"
            ? { type: "text_delta", text: block.text }
            : { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
      },
      { type: "content_block_stop", index },
    ]),
    {
      type: "message_delta",
      delta: { stop_reason: blocks.at(-1).type === "text" ? "end_turn" : "tool_use" },
      usage,
    },
    { type: "message_stop" },
  ];
};

const server = http.createServer((request, response) => {
  let body = "";

  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const asked = body.startsWith("{") ? JSON.parse(body) : {};

    if (asked.stream !== true) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ input_tokens: 10, content: [text("ok")] }));

      return;
    }

    const said = JSON.stringify(asked.messages);

    if (said.includes("<project-chat-note>\\nCRASH one")) {
      response.statusCode = 400;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", message: "CRASHED" },
        }),
      );

      return;
    }

    response.setHeader("content-type", "text/event-stream");

    for (const event of events(answer(asked)))
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
});

// Each Node process loads this file. The first has the port, and none stays open for it.
server.on("error", () => {});

server.listen(8787, "127.0.0.1").unref();
