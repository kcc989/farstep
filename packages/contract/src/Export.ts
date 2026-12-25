import { Entry } from "./Thread.ts";

/** How much of a thread an export holds. */
export type ExportDetail = "messages" | "full";

/** Longest tool input or output that a full export keeps, in characters. */
export const EXPORT_TOOL_TEXT_LIMIT = 4000;

const clip = (text: string) =>
  text.length <= EXPORT_TOOL_TEXT_LIMIT
    ? text
    : `${text.slice(0, EXPORT_TOOL_TEXT_LIMIT)}\n… (${text.length - EXPORT_TOOL_TEXT_LIMIT} more characters)`;

/** A code fence longer than any run of backticks in the text, so the text cannot close it. */
const fenced = (text: string) => {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);

  return `${fence}\n${text}\n${fence}`;
};

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

const stamp = (at: number) => new Date(at).toISOString().replace("T", " ").slice(0, 16) + " UTC";

/** What a person answered on a card, or null. */
const answer = ({ at, said }: { readonly at: number; readonly said?: string }) =>
  said === undefined ? null : `## You · ${stamp(at)}\n\n${said}`;

/** One entry as Markdown, or null when the export leaves it out. */
const entryMarkdown = (entry: Entry, detail: ExportDetail): string | null => {
  const full = detail === "full";

  return Entry.match(entry, {
    User: (value) => {
      const files = (value.attachments ?? []).map((file) => `- ${file.name}`).join("\n");

      return `## You · ${stamp(value.at)}\n\n${value.text}${files === "" ? "" : `\n\nFiles:\n${files}`}`;
    },
    Assistant: (value) => `## Agent · ${stamp(value.at)}\n\n${value.text}`,
    Thinking: (value) =>
      full ? `<details><summary>Thinking</summary>\n\n${value.text}\n\n</details>` : null,
    ToolCall: (value) => (full ? `**Tool: ${value.name}**\n\n${fenced(clip(value.input))}` : null),
    ToolResult: (value) =>
      full
        ? `**${value.isError ? "Tool error" : "Tool result"}**\n\n${fenced(clip(value.output))}`
        : null,
    Routed: (value) =>
      `_${value.action === "started" ? "Started" : "Followed up in"} thread: ${value.title}_`,
    Report: (value) => `## Report from a thread · ${stamp(value.at)}\n\n${value.report.summary}`,
    Message: (value) =>
      `## ${value.direction === "in" ? "Message from" : "Message to"} ${value.title} · ${stamp(value.at)}\n\n${value.text}`,
    StateChanged: () => null,
    Artifact: (value) => `_Artifact: ${value.title} (version ${value.version})_`,
    Notice: (value) => quoted(value.text),
    McpInput: (value) => (full ? `_${value.server} asked for input for ${value.tool}_` : null),
    McpInputDone: (value) => answer(value),
    Approval: (value) => (full ? `_Approval asked for ${value.tool}_` : null),
    ApprovalDone: (value) =>
      answer(value) ??
      (full
        ? `_Approval: ${value.withdrawn === true ? (value.over ?? "no longer needed") : value.decision}_`
        : null),
    McpApp: () => null,
  });
};

/** A thread as one Markdown document: messages always, tool calls and thinking for "full". */
export const transcriptMarkdown = (options: {
  readonly title: string;
  readonly exportedAt: number;
  readonly entries: ReadonlyArray<Entry>;
  readonly detail: ExportDetail;
}): string =>
  [
    `# ${options.title}`,
    `_Exported from Farstep on ${stamp(options.exportedAt)}._`,
    ...options.entries.flatMap((entry) => {
      const text = entryMarkdown(entry, options.detail);

      return text === null ? [] : [text];
    }),
  ].join("\n\n") + "\n";

/** A thread as JSON: every entry as the API sends it. */
export const transcriptJson = (options: {
  readonly title: string;
  readonly exportedAt: number;
  readonly entries: ReadonlyArray<Entry>;
}): string =>
  JSON.stringify(
    {
      title: options.title,
      exportedAt: new Date(options.exportedAt).toISOString(),
      entries: options.entries,
    },
    null,
    2,
  );

/** A safe file name for an export: the title in lowercase words and the extension. */
export const transcriptFileName = (title: string, extension: "md" | "json"): string => {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

  return `${base === "" ? "thread" : base}.${extension}`;
};
