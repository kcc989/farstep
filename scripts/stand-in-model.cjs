// A model with a script, for Claude Code in a workspace. The checks `background`, `context` and `threads` of
// scripts/acceptance.ts give it to Node in NODE_OPTIONS, because a project chat runs no setup script. So
// it runs in the process that keeps Claude Code open, and comes back with a workspace that stopped.
// "LEAVE <seconds>" leaves a command in the background, and "HOLD <seconds>" waits for one. "SAY <word>" gets the answer ANSWER-<word>.
// "LOOK <word>" says where the request has that word, and "SEARCH <word>" what `search_history` finds.
// "HAND four" starts four threads: one gets an error of the model, two wait, and one fills its context.
// "HAND <number>" starts that many threads, which all wait.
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

const PARTS = ["CRASH one", "WAIT two", "WAIT three", "FULL four"];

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

  if (heard.includes("<context-full>"))
    return [report({ outcome: "blocked", summary: "Half is done.", left: "NEXT four" })];

  if (heard.includes("OLDTOOL-42")) return [bash("sleep 4; echo OLDTOOL-$((40+2))", false)];

  if (waited !== null)
    return [
      report({ outcome: "done", summary: `ENDED-${waited[1]} memory=${has("REMEMBERED-77")}` }),
    ];

  const [, does, word] = [...heard.matchAll(/\b(HAND|WAIT|FULL|NEXT) (\w+)/g)].at(-1) ?? [];

  if (does === "HAND")
    return partsOf(word).map((note) =>
      tool("mcp__project__start_thread", { title: `Do ${note}`, note }),
    );

  if (does === "WAIT") return [bash(`sleep 25; echo WAITED-${word}`, false)];

  if (does === "FULL") return [bash("echo OLDTOOL-$((40+2))", false)];

  if (does === "NEXT")
    return [
      report({
        outcome: "done",
        summary: `ENDED-${word} memory=${has("REMEMBERED-77")} goal=${has("FULL four")} old=${has("OLDTOOL-42")}`,
      }),
    ];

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

/** What the model says to all that came after its last words. */
const answer = (asked) => {
  const { messages } = asked;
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
  const full = blocks.some((block) => block.input?.command?.includes("OLDTOOL"));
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
