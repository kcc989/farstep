// A model with a script, for the check `busy` of scripts/acceptance.ts: in Gemini's format for
// Antigravity, and in OpenRouter's for our own agent. The first runs in the workspace (`serveBeside`).
// The second runs in the server of a test deployment (`answerHere`), because our
// own agent asks its model from there: scripts/stand-in.ts puts this file into pi-ai. The local server
// (scripts/local-server.ts) uses it too.
//
// "HOLD <seconds>" waits for a command. "SAY <word>" gets the answer ANSWER-<word>, and the
// output of the command gets GOT-RESULT. "ASK-KEY <name> <host>" makes it call secret_request, and
// KEY-IS-THERE is its answer to the news that the key is there. "START-WORKFLOW" makes it start one
// (`WORKFLOW`), and an agent of it gives the result {"count": 3} when it has the tool. The message of the check `smoke`
// gets the text it asks for.

const PORT = 8787;

const command = (seconds) => `sleep ${seconds}; echo HELD-RESULT`;

/** What the model says to all that came after its last words. */
const answer = (heard) => {
  const said = [...heard.matchAll(/\bSAY (\w+)/g)].map(([, word]) => `ANSWER-${word}`);

  // The command itself has the word too, and an agent can name the command.
  if (/(?<!echo )HELD-RESULT/.test(heard)) said.push("GOT-RESULT");

  if (said.length > 0) return { text: said.join(" ") };

  const seconds = [...heard.matchAll(/\bHOLD (\d+)/g)].at(-1)?.[1];

  return seconds === undefined ? { text: "HEARD-OTHER" } : { command: command(seconds) };
};

/** All that a message holds, whatever its form. */
const heardIn = (messages, role) =>
  JSON.stringify(
    messages.slice(messages.findLastIndex((message) => message.role === role) + 1),
  ).replaceAll("\\n", " ");

const lines = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

const SECRET = "secret_request";

/** An agent with a result in JSON, two agents beside each other, and what became of them. */
const WORKFLOW = `export const meta = { name: 'check-parts', description: 'For the check' }
phase('Count')
const { count } = await agent('How many?', { schema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] } })
phase('Look')
const seen = await parallel(['one', 'two'].map((part) => () => agent('SAY ' + part + count)))
return seen.join(' ') + ' ' + args`;

const RUN = "workflow_run";

const RESULT = "workflow_result";

/** The call that the message asks for, or null: the name of the tool and what it gets. */
const wantedIn = (said) => {
  const [, name, host] = /ASK-KEY (\w+) ([\w.-]+)/.exec(said) ?? [];

  if (name !== undefined) return [SECRET, { name, host, reason: "For the check." }];

  if (said.includes("START-WORKFLOW")) return [RUN, { script: WORKFLOW, args: "GIVEN" }];

  return said.includes("How many?") ? [RESULT, { result: { count: 3 } }] : null;
};

/** The call for "ASK-KEY" and the others, once for each message: first the search, when the tool is not loaded yet. */
const askingFor = ({ messages, tools = [] }) => {
  {
    const at = messages.findLastIndex((m) => m.role === "user");
    const words = JSON.stringify(messages[at] ?? "").split("</recent-turns>").at(-1);
    const done = messages.slice(at + 1).filter((m) => m.role === "tool").length;
    const name = (end) => tools.map((t) => t.function?.name).find((n) => n?.endsWith(end));
    const use = (end, input) => ({ name: name(end), arguments: JSON.stringify(input) });
    if (words.includes("DO-WORK")) {
      if (name("work_report") === undefined)
        return done === 0 && name("start_thread") ? use("start_thread", { title: "Make two designs" }) : null;
      const second = words.includes("SECOND");
      const steps = second
        ? [["work_report", { outcome: "done", summary: "It is blue now." }]]
        : [
            ["share_files", { paths: ["pics/a.png", "pics/b.png", "pics/c.csv"] }],
            ["work_report", { outcome: "blocked", summary: "Pick a design.", picture: "/tmp/none.png" }],
            ["work_report", { outcome: "blocked", summary: "Pick a design.", picture: "/tmp/b.png" }],
          ];
      return steps[done] ? use(...steps[done]) : null;
    }
  }
  const from = messages.findLastIndex((message) => message.role === "user");

  // The project chat reads its earlier turns ahead of the new message.
  const said = JSON.stringify(messages[from] ?? "")
    .split("</recent-turns>")
    .at(-1);

  const [tool, input] = wantedIn(said) ?? [];

  const called = messages
    .slice(from + 1)
    .flatMap((message) => message.tool_calls ?? [])
    .map((call) => call.function.name);

  if (tool === undefined || called.some((name) => name.endsWith(tool))) return null;

  const loaded = tools.map((item) => item.function?.name).find((name) => name?.endsWith(tool));

  if (loaded !== undefined) return { name: loaded, arguments: JSON.stringify(input) };

  return called.includes("tool_search")
    ? null
    : { name: "tool_search", arguments: JSON.stringify({ query: tool }) };
};

const openrouter = (asked) => {
  const hasShell = asked.tools?.some((tool) => tool.function?.name === "bash");
  const heard = heardIn(asked.messages, "assistant");

  // The last one: the project chat reads its earlier turns ahead of the new message.
  const exact = [...heard.matchAll(/Reply with this exact text and nothing else: ([\w-]+)/g)].at(
    -1,
  )?.[1];

  const does = hasShell ? answer(heard) : { text: exact ?? "Stand-in" };
  const asks = askingFor(asked);

  if (/The owner added the secret/.test(heard)) does.text = "KEY-IS-THERE";

  if (/Farstep did not pass it on/.test(heard)) does.text = "WORDS-DROPPED";

  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

  const chunk = (delta, finish) => ({
    id: "gen-1",
    object: "chat.completion.chunk",
    created: 1,
    model: asked.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    usage: finish === null ? undefined : usage,
  });

  if (asked.stream !== true)
    return Response.json({
      ...chunk({}, "stop"),
      object: "chat.completion",
      choices: [
        { index: 0, message: { role: "assistant", content: "Stand-in" }, finish_reason: "stop" },
      ],
    });

  const call = {
    index: 0,
    id: `call_${crypto.randomUUID()}`,
    type: "function",
    function: asks ?? { name: "bash", arguments: JSON.stringify({ command: does.command }) },
  };

  const events =
    does.command === undefined && asks === null
      ? [chunk({ role: "assistant", content: does.text }, null), chunk({}, "stop")]
      : [chunk({ role: "assistant", tool_calls: [call] }, null), chunk({}, "tool_calls")];

  return new Response(`${lines(events)}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};

const gemini = (asked) => {
  const hasShell = JSON.stringify(asked.tools ?? "").includes('"run_command"');
  const does = hasShell ? answer(heardIn(asked.contents, "model")) : { text: "Stand-in" };

  const call = {
    name: "run_command",
    // The longest that this CLI waits for a command before it goes on beside it.
    args: { CommandLine: does.command, WaitMsBeforeAsync: 10_000, toolSummary: "Wait" },
  };

  return lines([
    {
      candidates: [
        {
          index: 0,
          content: {
            role: "model",
            parts: [does.command === undefined ? { text: does.text } : { functionCall: call }],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
    },
  ]);
};

/** A Gemini address on this machine. */
export const serve = () =>
  process
    .getBuiltinModule("node:http")
    .createServer((request, response) => {
      let body = "";

      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const streams = request.url?.includes(":streamGenerateContent") === true;

        response.setHeader("content-type", streams ? "text/event-stream" : "application/json");
        response.end(streams ? gemini(JSON.parse(body)) : "{}");
      });
    })
    .listen(PORT, "127.0.0.1");

const answers = () =>
  new Promise((resolve) => {
    // Not `fetch`: its open connection would keep the hook alive for some seconds.
    const socket = process.getBuiltinModule("node:net").connect(PORT, "127.0.0.1");

    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });

/**
 * For NODE_OPTIONS: Farstep's hook is a Node process, and Antigravity waits for it before it asks its
 * model. So the model is there in each workspace. A setup script does not run in one that starts
 * from a saved copy.
 */
export const serveBeside = async () => {
  // The process that it starts reads this file too.
  if (process.env.STAND_IN_SERVES !== undefined || (await answers())) return;

  const { NODE_OPTIONS: _this, ...env } = process.env;
  const code = `import { serve } from ${JSON.stringify(import.meta.url)}; serve();`;

  process
    .getBuiltinModule("node:child_process")
    .spawn(process.execPath, ["--input-type=module", "-e", code], {
      detached: true,
      env: { ...env, STAND_IN_SERVES: "1" },
      stdio: "ignore",
    })
    .unref();

  for (let tries = 0; tries < 50 && !(await answers()); tries += 1)
    await new Promise((resolve) => setTimeout(resolve, 100));
};

let here = false;

/** The end of a key whose plan is used up, for the check `fallback`. */
const USED_UP = "-used-up";

const OPENROUTER = "https://openrouter.ai/api/v1/";

/**
 * In the server: what goes to OpenRouter's models is answered here, and all else goes on. With a
 * key, only for requests that have it, and the check of the key is answered too.
 */
export const answerHere = (key = null) => {
  if (here) return;

  here = true;

  const send = globalThis.fetch;

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);

    const asks = request.headers.get("authorization");
    const usedUp = key !== null && asks === `Bearer ${key}${USED_UP}`;

    if (key !== null && !usedUp && asks !== `Bearer ${key}`) return send(input, init);

    if (usedUp && request.url === `${OPENROUTER}chat/completions`)
      return Response.json(
        { error: { code: 400, message: "You have hit your usage limit. Try again in ~95 min." } },
        { status: 400 },
      );

    if (request.url === `${OPENROUTER}chat/completions`) {
      const asked = await request.json();

      // On this machine only: the check `secret` reads in the log all that a model was sent.
      if (key !== null)
        for (const message of asked.messages)
          console.log(`MODEL-WAS-SENT ${JSON.stringify(message)}`);

      return openrouter(asked);
    }

    if (key !== null && request.url === `${OPENROUTER}key`) return Response.json({ data: {} });

    return send(input, init);
  };
};
