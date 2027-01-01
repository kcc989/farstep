/** Who has the tools: what is rare for one kind of thread is another's daily work. */
export type Kind = "orchestrator" | "worker" | "reviewer" | "chat";

/** The names of tools, for each server. */
type Lists = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Farstep's own tools that few messages need. The agent finds them with tool search, or calls
 * them from a program, so their definitions stay out of each model call. Every other tool of
 * Farstep's own servers is there from the start. The names that a prompt tells an agent to call
 * as a routine must not be here.
 *
 * Each definition is read again with every model call, and a search costs one call. So a tool
 * belongs here when fewer than about one turn in twenty needs it.
 */
const RARE: Lists = new Map([
  [
    "project",
    new Set([
      "app_errors",
      "app_usage",
      "ask_withdraw",
      "automation_create",
      "automation_list",
      "automation_runs",
      "automation_update",
      "change_comment",
      "ci_start",
      "customize",
      "customize_read",
      "deploy_read",
      "deploy_start",
      "extension_install",
      "extension_remove",
      "issue_update",
      "merge_grant",
      "network_request",
      "settings_read",
      "settings_update",
      "thread_update",
      "workflow_read",
      "workflow_run",
      "workflow_save",
      "workflow_stop",
    ]),
  ],
  [
    "artifacts",
    new Set([
      "comment_reply",
      "data_delete",
      "data_get",
      "data_list",
      "data_set",
      "page_use",
      "tab_set",
    ]),
  ],
  ["memory", new Set(["memory_delete", "memory_history"])],
]);

/** A worker changes code. Its report opens the pull request, and Farstep follows the checks. */
const RARE_FOR_WORKER: Lists = new Map([
  [
    "project",
    new Set([
      "change_list",
      "change_merge",
      "change_open",
      "ci_status",
      "ci_wait",
      "issue_create",
      "issue_list",
      "issue_read",
      "issue_start",
      "preview_read",
      "preview_cleanup",
      "reviewer_rule_suggest",
      "reviewer_test_cases",
      "reviewer_test_read",
      "reviewer_test_start",
      "reviewer_test_stop",
      "thread_list",
      "wake_me",
    ]),
  ],
  // page_guide and document_write stay: they are what a page and a write-up start with.
  ["artifacts", new Set(["page_edit", "page_open", "page_read", "page_write"])],
  ["cards", new Set(["map", "scores", "standings", "weather"])],
]);

/** Of the project's tools, the project chat starts with these alone. */
const FIRST_FOR_PROJECT_CHAT: ReadonlySet<string> = new Set([
  "start_thread",
  "message_thread",
  "stop_thread",
  "remember",
  "search_history",
  "stay_quiet",
]);

const RARE_FOR_PROJECT_CHAT: Lists = new Map([
  // It has `remember`.
  ["memory", new Set(["memory_append", "memory_create", "memory_str_replace"])],
]);

const EXTRA: ReadonlyMap<Kind, Lists> = new Map([
  ["worker", RARE_FOR_WORKER],
  ["orchestrator", RARE_FOR_PROJECT_CHAT],
]);

const listsFor = (kind: Kind): ReadonlyArray<Lists> => {
  const extra = EXTRA.get(kind);

  return extra === undefined ? [RARE] : [RARE, extra];
};

export const isRare = (server: string, tool: string, kind: Kind) =>
  (kind === "orchestrator" && server === "project" && !FIRST_FOR_PROJECT_CHAT.has(tool)) ||
  listsFor(kind).some((lists) => lists.get(server)?.has(tool) === true);

/** Whether a server has such tools: Claude Code must then not load all of it at the start. */
export const hasRare = (server: string, kind: Kind) =>
  listsFor(kind).some((lists) => lists.has(server));

/** A server's tools for its list, with Claude Code's mark on the ones it loads at the start. */
export const marked = (
  server: string,
  tools: ReadonlyArray<{ readonly name: string }>,
  kind: Kind,
) =>
  tools.map((tool) =>
    isRare(server, tool.name, kind) ? tool : { ...tool, _meta: { "anthropic/alwaysLoad": true } },
  );
