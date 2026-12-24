/**
 * Farstep's own tools that few messages need. The agent finds them with tool search, or calls
 * them from a program, so their definitions stay out of each model call. Every other tool of
 * Farstep's own servers is there from the start. The names that a prompt tells an agent to call
 * as a routine must not be here.
 */
const RARE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "project",
    new Set([
      "app_errors",
      "automation_create",
      "automation_list",
      "automation_runs",
      "automation_update",
      "change_comment",
      "ci_start",
      "customize",
      "customize_read",
      "goal_pause",
      "goal_read",
      "issue_update",
      "merge_grant",
      "settings_read",
      "settings_update",
      "thread_update",
    ]),
  ],
  [
    "artifacts",
    new Set(["data_delete", "data_get", "data_list", "data_set", "page_use", "tab_set"]),
  ],
  ["memory", new Set(["memory_delete", "memory_history"])],
]);

export const isRare = (server: string, tool: string) => RARE.get(server)?.has(tool) === true;

/** Whether a server has such tools: Claude Code must then not load all of it at the start. */
export const hasRare = (server: string) => RARE.has(server);

/** A server's tools for its list, with Claude Code's mark on the ones it loads at the start. */
export const marked = (server: string, tools: ReadonlyArray<{ readonly name: string }>) =>
  tools.map((tool) =>
    isRare(server, tool.name) ? tool : { ...tool, _meta: { "anthropic/alwaysLoad": true } },
  );
