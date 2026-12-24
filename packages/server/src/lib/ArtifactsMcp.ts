import {
  ARTIFACT_DATA_VALUE_LIMIT,
  type ArtifactDataReply,
  type ArtifactDataRequest,
  isArtifactId,
  parseArtifactTools,
} from "@farstep/contract/Artifact";
import { PROJECT_TAB_NAME_LIMIT, ProjectIcon, tabNameOf } from "@farstep/contract/Project";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { LIST_LIMIT } from "./ArtifactData.ts";
import { type ArtifactBlock, ARTIFACTS_SERVER, noPage, pageGuide, tabIconOf } from "./Artifacts.ts";
import * as PageCheck from "./PageCheck.ts";
import * as RareTools from "./RareTools.ts";
import type { Body, Request, ToolCall } from "./MemoryMcp.ts";

/**
 * The built-in `artifacts` MCP server: an artifact's page or document, its saved data and its tab in
 * the side panel, for every thread of its project. The page reads and writes the same data through the
 * app, so an agent can fill a tracker, read what the owner entered, or fix a
 * value, in a chat with or without a workspace.
 */

/** Tools that change nothing: never asked about. */
export const READ_TOOLS: ReadonlyArray<string> = [
  `mcp__${ARTIFACTS_SERVER}__data_list`,
  `mcp__${ARTIFACTS_SERVER}__data_get`,
  `mcp__${ARTIFACTS_SERVER}__page_read`,
  `mcp__${ARTIFACTS_SERVER}__page_open`,
  `mcp__${ARTIFACTS_SERVER}__page_guide`,
];

/** What page_edit changes. What is left out stays as it is. */
export const PageChange = Schema.Struct({
  edits: Schema.Array(
    Schema.Struct({
      find: Schema.String,
      replace: Schema.String,
      all: Schema.optional(Schema.Boolean),
    }),
  ),
  title: Schema.optional(Schema.String),
  /** As in the block's `tools` attribute. */
  tools: Schema.optional(Schema.String),
});

export type PageChange = typeof PageChange.Type;

/** What page_use does. */
export const UseRequest = Schema.Struct({
  steps: Schema.optional(Schema.Array(PageCheck.Step)),
  script: Schema.optional(Schema.String),
  try: Schema.optional(Schema.Boolean),
});

export type UseRequest = typeof UseRequest.Type;

/** What comment_reply takes. */
export const CommentReply = Schema.Struct({
  comment: Schema.String,
  text: Schema.String,
  resolve: Schema.optional(Schema.Boolean),
});

export type CommentReply = typeof CommentReply.Type;

/** What an agent asks for a page's tab: its new name and icon, or null to take it away. */
export type TabRequest = { readonly name: string; readonly icon: string | undefined } | null;

/** Characters of one answer the model reads. */
const RESULT_LIMIT = 60_000;

/** The whole page of an artifact now, or null when the project has none with this id. */
export interface PageNow {
  readonly title: string;
  readonly version: number;
  readonly html: string;
  /** Only for a document: its text, and its open comments as the agent reads them. */
  readonly markdown?: string | undefined;
  readonly comments?: string | undefined;
}

/** What a tool says, and whether it did not work. */
export interface Said {
  readonly ok: boolean;
  readonly text: string;
}

export interface Deps {
  /** Whose tools they are: a worker finds most of them with a search. */
  readonly kind: Effect.Effect<RareTools.Kind, never, RuntimeContext>;
  readonly page: (artifactId: string) => Effect.Effect<PageNow | null, never, RuntimeContext>;
  /** Save a whole page, and open it. */
  readonly write: (block: ArtifactBlock) => Effect.Effect<Said, never, RuntimeContext>;
  /** Save a whole document. `read`: the version that the agent read last, if it says so. */
  readonly writeDocument: (
    block: ArtifactBlock,
    read: number | undefined,
  ) => Effect.Effect<Said, never, RuntimeContext>;
  /** Answer a comment on a document. */
  readonly reply: (
    artifactId: string,
    reply: CommentReply,
  ) => Effect.Effect<Said, never, RuntimeContext>;
  /** Save a new version with these changes, and open it. */
  readonly edit: (
    artifactId: string,
    change: PageChange,
  ) => Effect.Effect<Said, never, RuntimeContext>;
  /** Open the page in a browser. */
  readonly open: (artifactId: string) => Effect.Effect<Said, never, RuntimeContext>;
  /** Use the page as a person does. `keep`: what it saves stays saved. */
  readonly use: (
    artifactId: string,
    request: UseRequest,
  ) => Effect.Effect<Said, never, RuntimeContext>;
  /** `known`: the project has an artifact with this id. */
  readonly run: (
    artifactId: string,
    request: ArtifactDataRequest,
  ) => Effect.Effect<
    { readonly known: boolean; readonly reply: ArtifactDataReply },
    never,
    RuntimeContext
  >;
  /** Give a page a tab in the side panel, or take it away. The text says what happened. */
  readonly tab: (artifactId: string, tab: TabRequest) => Effect.Effect<Said, never, RuntimeContext>;
}

const artifact = { type: "string", description: "The artifact's id, such as sales-report." };

const key = { type: "string", description: 'The key, such as "task/42".' };

/** A model that reaches its output limit sends a call with no arguments, or only the first ones. */
const CUT_CALL =
  "Nothing was saved: the call has no id, title or page. Your answer was probably cut off because it was too long. Call page_write again now with a shorter page, and write the page only in the call, not in your thoughts. You can add more with page_edit after that.";

const CUT_DOCUMENT =
  "Nothing was saved: the call has no id, title or text. Your answer was probably cut off because it was too long. Call document_write again now with the first part, and add the rest with page_edit.";

export const TOOLS = [
  {
    name: "page_guide",
    description:
      "How to build an artifact's page: its size, sandbox, saved data, stylesheet, design and tab. Read it once before you make or change a page.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "page_write",
    description:
      "Make an artifact: save a whole HTML page under an id. An id that exists gets a new version. Farstep then opens the page in a browser and gives you the errors it found. Read page_guide first.",
    inputSchema: {
      type: "object",
      // The title comes first, so that the owner can read what is made while the page is written.
      properties: {
        title: { type: "string", description: "The title the owner sees, such as Sales report." },
        artifact: {
          type: "string",
          description: 'Lowercase letters, digits and "-", at most 64, such as sales-report.',
        },
        tools: {
          type: "string",
          description: "The MCP tools the page calls, as server/tool with spaces between them.",
        },
        tab: {
          type: "string",
          description: "Only when the owner wants the page as a tab: its name.",
        },
        icon: { type: "string", enum: ProjectIcon.literals, description: "The icon of the tab." },
        html: { type: "string", description: "The whole page, from <!DOCTYPE html> to </html>." },
      },
      required: ["title", "artifact", "html"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "document_write",
    description:
      "Save a document that the owner reads, edits and comments on: a plan, research, a report, a spec. An id that exists gets a new version. To change parts of it, use page_edit.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The title the owner sees, such as Launch plan." },
        artifact: {
          type: "string",
          description: 'Lowercase letters, digits and "-", at most 64, such as launch-plan.',
        },
        version: {
          type: "number",
          description: "Only for a document that exists: the version that you read last.",
        },
        tab: {
          type: "string",
          description: "Only when the owner wants the document as a tab: its name.",
        },
        icon: { type: "string", enum: ProjectIcon.literals, description: "The icon of the tab." },
        markdown: {
          type: "string",
          description:
            "The whole text as Markdown: headings from ##, lists, task lists, tables, code, links and quotes. No HTML. The title stands above it, so do not repeat it.",
        },
      },
      required: ["title", "artifact", "markdown"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "comment_reply",
    description:
      "Answer a comment of the owner on a document, after you changed the text for it. page_read lists the open comments with their ids.",
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        comment: { type: "string", description: "The comment's id, from page_read." },
        text: {
          type: "string",
          description: "What you changed, or your question, in a line or two.",
        },
        resolve: { type: "boolean", description: "true when nothing is left to decide." },
      },
      required: ["artifact", "comment", "text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "page_read",
    description: `Read an artifact as it is now: the HTML of a page, or the Markdown of a document with its open comments. At most ${RESULT_LIMIT} characters at a time.`,
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        from: { type: "number", description: "Start at this character. Omit for the start." },
      },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "page_edit",
    description:
      "Change parts of a page or a document that exists and save it as a new version. Each edit replaces text that is in it exactly once. All edits are saved together, or none. Farstep then opens a page in a browser and gives you the errors it found.",
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              find: { type: "string", description: "Text of the page, exactly as it is there." },
              replace: { type: "string", description: "The new text in its place." },
              all: { type: "boolean", description: "Replace it at each place where it is." },
            },
            required: ["find", "replace"],
            additionalProperties: false,
          },
        },
        title: { type: "string", description: "A new title. Omit to keep the title." },
        tools: {
          type: "string",
          description:
            "All MCP tools the page calls, as server/tool with spaces between them. Omit when they stay the same.",
        },
      },
      required: ["artifact", "edits"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "page_open",
    description:
      "Look at an artifact's page in a browser, with its saved data, on a phone's width and a wide one. Gives its errors, the text it shows, and the names of what you can click or fill in with page_use. It changes nothing.",
    inputSchema: {
      type: "object",
      properties: { artifact },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "page_use",
    description:
      "Use an artifact's page as the owner does: click, type, choose, then read what it shows. What the page saves is saved, and the owner sees it. With try, it works on a copy and nothing is kept: use that to test a page. Each call opens the page again, so do what belongs together in one call. The page cannot call MCP tools or send messages here: call those tools yourself.",
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        steps: {
          type: "array",
          maxItems: PageCheck.STEP_LIMIT,
          description: "What to do, in order. It stops at the first step that cannot be done.",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: PageCheck.Step.fields.action.literals },
              target: {
                type: "string",
                description:
                  'The name of the button or field as page_open lists it, such as "Add", or "Done #2" for the second of the same name. A CSS selector works too.',
              },
              value: {
                type: "string",
                description:
                  "The text to type, the option to choose, the key to press (such as Enter), or the milliseconds to wait.",
              },
            },
            required: ["action"],
            additionalProperties: false,
          },
        },
        script: {
          type: "string",
          description:
            "For what steps cannot do: the body of an async JavaScript function that runs in the page after them. You get what it returns.",
        },
        try: { type: "boolean", description: "true works on a copy: nothing is kept." },
      },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "data_list",
    description: `List an artifact's saved data in key order: each key, its value and when it was saved, at most ${LIST_LIMIT} at a time.`,
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        prefix: { type: "string", description: "Only keys that start with this. Omit for all." },
        after: { type: "string", description: "List on after this key (the last answer's next)." },
      },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "data_get",
    description: "Read one saved value of an artifact. The answer is null when the key has none.",
    inputSchema: {
      type: "object",
      properties: { artifact, key },
      required: ["artifact", "key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "data_set",
    description: `Save one value of an artifact, in place of the value the key has. The value is any JSON, at most ${ARTIFACT_DATA_VALUE_LIMIT} characters. An open page is told that its data changed.`,
    inputSchema: {
      type: "object",
      properties: { artifact, key, value: { description: "Any JSON value." } },
      required: ["artifact", "key", "value"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "data_delete",
    description: "Delete one saved value of an artifact.",
    inputSchema: {
      type: "object",
      properties: { artifact, key },
      required: ["artifact", "key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "tab_set",
    description:
      "Show an artifact as a tab in the project's side panel, rename its tab, or take the tab away. Everyone in the project sees it, and the chat shows a card with Undo. Use it when the owner asks for it.",
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        name: {
          type: "string",
          description: `One or two words, at most ${PROJECT_TAB_NAME_LIMIT} characters.`,
        },
        icon: { type: "string", enum: ProjectIcon.literals },
        remove: { type: "boolean", description: "true takes the tab away. The page stays." },
      },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

const Args = Schema.Struct({
  artifact: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  prefix: Schema.optional(Schema.String),
  after: Schema.optional(Schema.String),
  value: Schema.optional(Schema.Unknown),
  name: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  remove: Schema.optional(Schema.Boolean),
  from: Schema.optional(Schema.Number),
});

const ok = (text: string) => ({ text, isError: false });

const fail = (text: string) => ({ text, isError: true });

/** The data request of one tool call, or why there is none. */
const requestOf = (
  name: string,
  args: typeof Args.Type,
): ArtifactDataRequest | { readonly error: string } => {
  if (name === "data_list")
    return { op: "list", prefix: args.prefix ?? "", after: args.after ?? "", limit: LIST_LIMIT };

  if (args.key === undefined) return { error: "Give a key." };

  if (name === "data_get") return { op: "get", key: args.key };

  if (name === "data_delete") return { op: "delete", key: args.key };

  if (name === "data_set") {
    const json = args.value === undefined ? undefined : JSON.stringify(args.value);

    return json === undefined ? { error: "Give a value." } : { op: "set", key: args.key, json };
  }

  return { error: `No tool named ${name}.` };
};

/** Run one tool. Errors become tool results, so the agent can read and recover. */
export const callTool = (deps: Deps, call: ToolCall) =>
  Effect.gen(function* () {
    if (call.name === "page_guide") return ok(pageGuide);

    const decoded = Schema.decodeUnknownOption(Args)(call.arguments ?? {});

    if (Option.isNone(decoded)) return fail("The arguments do not match the tool's schema.");

    const args = decoded.value;
    const id = args.artifact ?? "";

    if (call.name === "page_write" && args.artifact === undefined) {
      return fail(CUT_CALL);
    }

    if (call.name === "document_write" && args.artifact === undefined) return fail(CUT_DOCUMENT);

    if (!isArtifactId(id)) return fail("Give the artifact's id.");

    if (call.name === "document_write" || call.name === "comment_reply")
      return yield* documentTool(deps, call, id);

    if (PAGE_TOOLS.includes(call.name)) return yield* pageTool(deps, call, id, args);

    if (call.name === "tab_set") {
      const name = tabNameOf(args.name ?? "");

      if (args.remove !== true && name === "") return fail("Give the tab a name.");

      const done = yield* deps.tab(id, args.remove === true ? null : { name, icon: args.icon });

      return done.ok ? ok(done.text) : fail(done.text);
    }

    const request = requestOf(call.name, args);

    if ("error" in request) return fail(request.error);

    const { known, reply } = yield* deps.run(id, request);

    if (!reply.ok) return fail(reply.message);

    if (request.op === "set")
      return ok(
        `Saved ${request.key}.${known ? "" : ` The project has no artifact ${id} yet: save its page with this id.`}`,
      );

    if (request.op === "delete") return ok(`Deleted ${request.key}.`);

    return ok(
      reply.json.length > RESULT_LIMIT
        ? `${reply.json.slice(0, RESULT_LIMIT)}\n[Cut at ${RESULT_LIMIT} characters. List with a prefix, or read one key.]`
        : reply.json,
    );
  });

/** One part of a page, and how to read on when there is more. */
const pagePart = ({ title, version, html, markdown, comments }: PageNow, from: number) => {
  const start = Math.max(0, Math.trunc(from));
  const end = start + RESULT_LIMIT;
  const text = markdown ?? html;

  return [
    ...(start > 0 || comments === undefined || comments === "" ? [] : [comments, ""]),
    `${markdown === undefined ? "" : "Document "}"${title}", version ${version}, ${text.length} characters${text.length > end ? `. Read on with from ${end}` : ""}:`,
    text.slice(start, end),
  ].join("\n");
};

/** What document_write takes, apart from the document's id. */
const NewDocument = Schema.Struct({
  title: Schema.String,
  markdown: Schema.String,
  version: Schema.optional(Schema.Number),
  tab: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
});

const asResult = (said: Said) => (said.ok ? ok(said.text) : fail(said.text));

const documentTool = (deps: Deps, call: ToolCall, id: string) =>
  Effect.gen(function* () {
    if (call.name === "comment_reply") {
      const reply = Schema.decodeUnknownOption(CommentReply)(call.arguments ?? {});

      return Option.isNone(reply)
        ? fail("Give the comment's id and a text.")
        : asResult(yield* deps.reply(id, reply.value));
    }

    const document = Schema.decodeUnknownOption(NewDocument)(call.arguments ?? {});

    if (Option.isNone(document)) return fail(CUT_DOCUMENT);

    const { title, markdown, version, icon } = document.value;
    const tab = tabNameOf(document.value.tab ?? "");

    return asResult(
      yield* deps.writeDocument(
        {
          id,
          title: title.trim() || id,
          html: "",
          markdown,
          tools: [],
          ...(tab === "" ? undefined : { tab: { name: tab, icon: tabIconOf(icon) } }),
        },
        version,
      ),
    );
  });

/** What page_write takes, apart from the page's id. */
const NewPage = Schema.Struct({
  title: Schema.String,
  html: Schema.String,
  tools: Schema.optional(Schema.String),
  tab: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
});

const PAGE_TOOLS: ReadonlyArray<string> = [
  "page_write",
  "page_read",
  "page_edit",
  "page_open",
  "page_use",
];

const pageTool = (deps: Deps, call: ToolCall, id: string, args: typeof Args.Type) =>
  Effect.gen(function* () {
    if (call.name === "page_read") {
      const page = yield* deps.page(id);

      return page === null ? fail(noPage(id)) : ok(pagePart(page, args.from ?? 0));
    }

    if (call.name === "page_write") {
      const page = Schema.decodeUnknownOption(NewPage)(call.arguments ?? {});

      if (Option.isNone(page)) return fail(CUT_CALL);

      const { title, html, tools, icon } = page.value;
      const tab = tabNameOf(page.value.tab ?? "");

      const saved = yield* deps.write({
        id,
        title: title.trim() || id,
        html,
        tools: parseArtifactTools(tools ?? ""),
        ...(tab === "" ? undefined : { tab: { name: tab, icon: tabIconOf(icon) } }),
      });

      return saved.ok ? ok(saved.text) : fail(saved.text);
    }

    if (call.name === "page_open") {
      const seen = yield* deps.open(id);

      return seen.ok ? ok(seen.text) : fail(seen.text);
    }

    if (call.name === "page_use") {
      const request = Schema.decodeUnknownOption(UseRequest)(call.arguments ?? {});

      if (Option.isNone(request)) return fail("The arguments do not match the tool's schema.");

      if ((request.value.steps?.length ?? 0) > PageCheck.STEP_LIMIT)
        return fail(`Give at most ${PageCheck.STEP_LIMIT} steps.`);

      const used = yield* deps.use(id, request.value);

      return used.ok ? ok(used.text) : fail(used.text);
    }

    const change = Schema.decodeUnknownOption(PageChange)(call.arguments ?? {});

    if (Option.isNone(change))
      return fail("Give edits: a list of { find, replace }, both of them text.");

    const saved = yield* deps.edit(id, change.value);

    return saved.ok ? ok(saved.text) : fail(saved.text);
  });

const answer = (deps: Deps, request: Request) =>
  Effect.gen(function* () {
    if (request.id === undefined) return null;

    const reply = { jsonrpc: "2.0" as const, id: request.id };

    if (request.method === "initialize")
      return {
        ...reply,
        result: {
          protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "farstep-artifacts", version: "1.0.0" },
        },
      };

    if (request.method === "ping") return { ...reply, result: {} };

    if (request.method === "tools/list")
      return {
        ...reply,
        result: { tools: RareTools.marked(ARTIFACTS_SERVER, TOOLS, yield* deps.kind) },
      };

    if (request.method === "tools/call") {
      const result = yield* callTool(deps, {
        name: request.params?.name ?? "",
        arguments: request.params?.arguments,
      });

      return {
        ...reply,
        result: { content: [{ type: "text", text: result.text }], isError: result.isError },
      };
    }

    return {
      ...reply,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    };
  });

const isBatch = (body: Body): body is ReadonlyArray<Request> => Array.isArray(body);

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (deps: Deps, body: Body) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(deps, body);

    const answers = yield* Effect.forEach(body, (message) => answer(deps, message));
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });
