/**
 * A stand-in for the four model services: it says what a check told it to, in the format of the
 * service that was asked. It keeps when each answer began, when it ended, and if it was cut off.
 */
import type * as Schema from "effect/Schema";

/** What the model does with one request: write text in pieces, run a command, start a subagent, or call a tool. */
export type Say =
  | { readonly pieces: ReadonlyArray<string>; readonly everyMs: number }
  | { readonly run: string }
  | { readonly delegate: string; readonly to?: string }
  | { readonly call: Call };

export interface Told {
  readonly say: Say;
  /** The request as it came, to see what the agent told the model. */
  readonly request: string;
  pieces: number;
  /** When the whole answer was out, or null. */
  endedAt: number | null;
  /** When the agent closed the connection before that, or null. */
  cutAt: number | null;
}

/** What each answer to the agent says it used. A check compares it with what Farstep reports. */
export const USED = { fresh: 1000, cached: 200, out: 50 } as const;

const NOTHING = { fresh: 0, cached: 0, out: 0 };

type Used = typeof USED | typeof NOTHING;

/** A call of one of the agent's own tools. */
export interface Call {
  readonly name: string;
  readonly args: Schema.JsonObject;
}

/** One service: how it starts an answer, says a piece of it, calls a tool and ends. */
interface Format {
  readonly path: RegExp;
  /** The agent's own tool for commands. A request without it is a side call, such as a title. */
  readonly shell: string;
  readonly open: (used: Used) => ReadonlyArray<object>;
  readonly piece: (text: string) => ReadonlyArray<object>;
  readonly end: (text: string, used: Used) => ReadonlyArray<object>;
  readonly call: (call: Call, used: Used) => ReadonlyArray<object>;
  readonly run: (command: string) => Schema.JsonObject;
  /** The call that starts a subagent with this task. */
  readonly delegate: (task: string, to?: string) => Call;
}

const anthropicUse = ({ cached, fresh, out }: Used) => ({
  input_tokens: fresh,
  cache_read_input_tokens: cached,
  cache_creation_input_tokens: 0,
  output_tokens: out,
});

const anthropicEnd = (reason: string, used: Used) => [
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: { stop_reason: reason, stop_sequence: null },
    usage: anthropicUse(used),
  },
  { type: "message_stop" },
];

const anthropicOpen = (used: Used) => ({
  type: "message_start",
  message: {
    id: `msg_${crypto.randomUUID()}`,
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-6",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { ...anthropicUse(used), output_tokens: 0 },
  },
});

const anthropic: Format = {
  path: /\/v1\/messages$/,
  shell: "Bash",
  open: (used) => [
    anthropicOpen(used),
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  ],
  piece: (text) => [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
  end: (_text, used) => anthropicEnd("end_turn", used),
  run: (command) => ({ command }),
  delegate: (prompt) => ({
    name: "Agent",
    args: { subagent_type: "general-purpose", description: "Help", prompt },
  }),
  call: ({ args, name }, used) => [
    anthropicOpen(used),
    {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: `toolu_${crypto.randomUUID()}`,
        name,
        input: {},
      },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(args) },
    },
    ...anthropicEnd("tool_use", used),
  ],
};

/** Farstep's own agent. `HELPER` in agents.ts is a subagent of the project. */
const toHelper = (prompt: string, to = "general-purpose"): Call => ({
  name: "task",
  args: { subagent_type: to, description: "Help", prompt },
});

const chatChunk = (delta: Schema.JsonObject, finish: string | null, used?: Used) => ({
  id: "gen-1",
  object: "chat.completion.chunk",
  created: 1,
  model: "stand-in",
  choices: [{ index: 0, delta, finish_reason: finish }],
  usage:
    used === undefined
      ? undefined
      : {
          prompt_tokens: used.fresh + used.cached,
          completion_tokens: used.out,
          total_tokens: used.fresh + used.cached + used.out,
          prompt_tokens_details: { cached_tokens: used.cached },
        },
});

const openrouter: Format = {
  path: /\/chat\/completions$/,
  shell: "bash",
  open: () => [chatChunk({ role: "assistant", content: "" }, null)],
  piece: (text) => [chatChunk({ content: text }, null)],
  end: (_text, used) => [chatChunk({}, "stop", used)],
  run: (command) => ({ command }),
  delegate: toHelper,
  call: ({ args, name }, used) => [
    chatChunk(
      {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: `call_${crypto.randomUUID()}`,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      null,
    ),
    chatChunk({}, "tool_calls", used),
  ],
};

const codexDone = (output: Schema.JsonObject, used: Used) => [
  { type: "response.output_item.done", output_index: 0, item: output },
  {
    type: "response.completed",
    response: {
      id: "resp_1",
      status: "completed",
      output: [output],
      usage: {
        input_tokens: used.fresh + used.cached,
        input_tokens_details: { cached_tokens: used.cached },
        output_tokens: used.out,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: used.fresh + used.cached + used.out,
      },
    },
  },
];

const codexMessage = (text: string) => ({
  type: "message",
  id: "msg_1",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text, annotations: [] }],
});

const codex: Format = {
  path: /\/codex\/responses$/,
  shell: "bash",
  open: () => [
    { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...codexMessage(""), status: "in_progress", content: [] },
    },
    {
      type: "response.content_part.added",
      item_id: "msg_1",
      output_index: 0,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    },
  ],
  piece: (text) => [
    {
      type: "response.output_text.delta",
      item_id: "msg_1",
      output_index: 0,
      content_index: 0,
      delta: text,
    },
  ],
  end: (text, used) => codexDone(codexMessage(text), used),
  run: (command) => ({ command }),
  delegate: toHelper,
  call: ({ args, name }, used) => {
    const id = crypto.randomUUID();

    const call = {
      type: "function_call",
      id: `fc_${id}`,
      call_id: `call_${id}`,
      name,
      arguments: JSON.stringify(args),
      status: "completed",
    };

    return [
      { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
      { type: "response.output_item.added", output_index: 0, item: { ...call, arguments: "" } },
      {
        type: "response.function_call_arguments.done",
        item_id: call.id,
        output_index: 0,
        arguments: call.arguments,
      },
      ...codexDone(call, used),
    ];
  },
};

const geminiChunk = (parts: ReadonlyArray<object>, used?: Used) => ({
  candidates: [
    {
      index: 0,
      content: { role: "model", parts },
      finishReason: used === undefined ? undefined : "STOP",
    },
  ],
  usageMetadata:
    used === undefined
      ? undefined
      : {
          promptTokenCount: used.fresh + used.cached,
          cachedContentTokenCount: used.cached,
          candidatesTokenCount: used.out,
          totalTokenCount: used.fresh + used.cached + used.out,
        },
});

const gemini: Format = {
  path: /:streamGenerateContent$/,
  shell: "run_command",
  open: () => [],
  piece: (text) => [geminiChunk([{ text }])],
  end: (_text, used) => [geminiChunk([{ text: "" }], used)],
  // The longest that this CLI waits for a command before it goes on beside it.
  run: (command) => ({ CommandLine: command, WaitMsBeforeAsync: 10_000, toolSummary: "Run it" }),
  delegate: (task) => ({
    name: "invoke_subagent",
    args: { TypeName: "self", Role: "Helper", Prompt: task },
  }),
  call: (call, used) => [geminiChunk([{ functionCall: call }], used)],
};

const FORMATS = [anthropic, openrouter, codex, gemini];

/** The model of one agent. `next` gives its answers in order; after the last it says "Done.". */
export const make = () => {
  const told: Array<Told> = [];
  let next: Array<Say> = [];

  const respond = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const format = FORMATS.find(({ path }) => path.test(pathname));

    if (format === undefined) return Response.json({});

    const raw = new Uint8Array(await request.arrayBuffer());

    const body = new TextDecoder().decode(
      request.headers.get("content-encoding") === "zstd" ? Bun.zstdDecompressSync(raw) : raw,
    );

    // A subagent of ours that only explores has no shell.
    const main = [format.shell, "grep"].some((name) => body.includes(`"name":"${name}"`));
    const say: Say = (main ? next.shift() : undefined) ?? { pieces: ["Done."], everyMs: 0 };
    const used = main ? USED : NOTHING;
    const one: Told = { say, request: body, pieces: 0, endedAt: null, cutAt: null };

    if (main) told.push(one);

    request.signal.addEventListener("abort", () => {
      if (one.endedAt === null) one.cutAt = Date.now();
    });

    const text = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      start: async (to) => {
        const send = (events: ReadonlyArray<object>) => {
          for (const event of events) {
            const name = "type" in event ? `event: ${String(event.type)}\n` : "";

            to.enqueue(text.encode(`${name}data: ${JSON.stringify(event)}\n\n`));
          }
        };

        try {
          if ("run" in say)
            send(format.call({ name: format.shell, args: format.run(say.run) }, used));
          else if ("delegate" in say)
            send(format.call(format.delegate(say.delegate, say.to), used));
          else if ("call" in say) send(format.call(say.call, used));
          else {
            send(format.open(used));

            for (const piece of say.pieces) {
              send(format.piece(piece));
              one.pieces += 1;
              await Bun.sleep(say.everyMs);

              if (one.cutAt !== null) return;
            }

            send(format.end(say.pieces.join(""), used));
          }

          if (format === openrouter) to.enqueue(text.encode("data: [DONE]\n\n"));

          to.close();
          one.endedAt = Date.now();
        } catch {
          // The agent closed the connection.
          one.cutAt ??= Date.now();
        }
      },
    });

    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  };

  return {
    respond,
    told,
    /** What the model says from now on. */
    says: (...answers: ReadonlyArray<Say>) => {
      next = [...answers];
      told.length = 0;
    },
  };
};

export type Model = ReturnType<typeof make>;
