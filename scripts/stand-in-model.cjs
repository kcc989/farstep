// A model with a script, for Claude Code in a workspace. The check `background` of
// scripts/acceptance.ts puts this file there and has NODE_OPTIONS load it, so it runs in the process
// that keeps Claude Code open, and comes back with a workspace that stopped.
// "LEAVE <seconds>" leaves a command in the background. "SAY <word>" gets the answer ANSWER-<word>.
"use strict";

const http = require("node:http");

const text = (said) => ({ type: "text", text: said });

const bash = (command, background) => ({
  type: "tool_use",
  id: `toolu_${Date.now()}`,
  name: "Bash",
  input: {
    command,
    description: "Wait",
    run_in_background: background,
    // Claude Code stops a command in the background after 10 minutes when it gets no time.
    timeout: background ? 7_200_000 : 120_000,
  },
});

/** What the model says to all that came after its last words. */
const answer = (messages) => {
  const from = messages.findLastIndex(({ role }) => role === "assistant") + 1;

  const heard = messages
    .slice(from)
    .flatMap(({ content }) => (Array.isArray(content) ? content : [text(content)]))
    .map((block) => block.text ?? JSON.stringify(block.content ?? ""))
    .join("\n");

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

    for (const event of events(answer(asked.messages)))
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
});

// Each Node process loads this file. The first has the port, and none stays open for it.
server.on("error", () => {});

server.listen(8787, "127.0.0.1").unref();
