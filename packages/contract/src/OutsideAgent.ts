import * as Schema from "effect/Schema";
import { ProjectId } from "./Ids.ts";

/**
 * Agents outside Farstep, such as Claude Code on a laptop, that give work to projects here. Each
 * deployment is the OAuth server for its own MCP address (docs/outside-agents.md). The agent opens
 * the web app, where a person picks the projects.
 */
export const OUTSIDE_PATHS = {
  mcp: "/mcp",
  resource: "/.well-known/oauth-protected-resource",
  server: "/.well-known/oauth-authorization-server",
  register: "/oauth/register",
  authorize: "/oauth/authorize",
  token: "/oauth/token",
  revoke: "/oauth/revoke",
  /** For the web app: what an agent asks, and the person's answer. A route, as `PUSH_PATH` is. */
  consent: "/oauth/consent",
} as const;

/** The web app's page that asks the person. The query of the authorize request goes with it. */
export const CONSENT_PAGE = "/connect-agent";

export const ConsentBody = Schema.Struct({
  /** The query of the authorize request, as the agent wrote it. The server checks it each time. */
  query: Schema.String,
  /** Missing: only say who asks. Null: the person said no. */
  projectIds: Schema.optionalKey(Schema.NullOr(Schema.Array(ProjectId))),
});

export type ConsentBody = typeof ConsentBody.Type;

export const ConsentAnswer = Schema.Struct({
  /** The name that the agent gives itself. Nobody checked it. */
  name: Schema.String,
  /** Where the browser goes back to: a host, or null for an app on this computer. */
  host: Schema.NullOr(Schema.String),
  /** After an answer: the address that takes the browser back to the agent. */
  next: Schema.NullOr(Schema.String),
});

export type ConsentAnswer = typeof ConsentAnswer.Type;
