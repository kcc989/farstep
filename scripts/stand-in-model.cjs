// A model with a script, for Claude Code in a workspace. The checks `background` and `context` of
// scripts/acceptance.ts give it to Node in NODE_OPTIONS, because a project chat runs no setup script. So
// it runs in the process that keeps Claude Code open, and comes back with a workspace that stopped.
// "LEAVE <seconds>" leaves a command in the background. "SAY <word>" gets the answer ANSWER-<word>.
// "LOOK <word>" says where the request has that word, and "SEARCH <word>" what `search_history` finds.
"use strict";

const http = process.getBuiltinModule("node:http");

const text = (said) => ({ type: "text", text: said });

const bash = (command, background) => ({
  type: "tool_use",
  id: `toolu_${Date.now()}`,
  name: "Bash",
  input: { command, description: "Wait", run_in_background: background },
});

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
    .find((block) => block.tool_use_id?.startsWith("toolu_search"));

  if (found !== undefined) return [text(`SEARCHED ${JSON.stringify(found.content)}`)];

  const last = [...heard.matchAll(/\b(SAY|LOOK|SEARCH) (\w+)/g)].at(-1);

  if (last?.[1] === "LOOK") return [text(look(last[2], asked))];

  if (last?.[1] === "SEARCH")
    return [
      {
        type: "tool_use",
        id: `toolu_search${Date.now()}`,
        name: "mcp__project__search_history",
        input: { query: last[2] },
      },
    ];

  const say = [...heard.matchAll(/\bSAY (\w+)/g)].at(-1);
  const leave = [...heard.matchAll(/\bLEAVE (\d+)/g)].at(-1);

  if (say !== undefined) return [text(`ANSWER-${say[1]}`)];

  if (heard.includes("STEP-DONE")) return [text("WORK-DONE")];

  if (heard.includes("<status>completed</status>"))
    return [text("WENT-ON"), bash("sleep 8; echo STEP-DONE", false)];

  if (leave !== undefined) return [bash(`sleep ${leave[1]}`, true)];

  return [text("LEFT-RUNNING")];
};

const events = (blocks) => {
  const usage = { input_tokens: 10, output_tokens: 5 };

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

    response.setHeader("content-type", "text/event-stream");

    for (const event of events(answer(asked)))
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
});

// Each Node process loads this file. The first has the port, and none stays open for it.
server.on("error", () => {});

server.listen(8787, "127.0.0.1").unref();
