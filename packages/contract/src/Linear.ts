import * as Schema from "effect/Schema";

/**
 * The Linear integration: one Linear OAuth app per deployment, which the owner
 * makes in Linear's settings and pastes into Settings > Integrations. Farstep
 * signs in as the app (actor=app), so agents act as the app in Linear and can be
 * mentioned or delegated issues. Containers never see a token: the MCP gateway
 * and the egress proxy add it.
 */

/** The name of the built-in MCP server that reaches Linear's own MCP server. */
export const LINEAR_SERVER = "linear";

/** The workspace the app is signed in to. */
export const LinearWorkspace = Schema.Struct({
  organizationId: Schema.String,
  name: Schema.String,
  urlKey: Schema.String,
  /** The app's own user in the workspace (what people mention or delegate to). */
  appUserId: Schema.String,
  appUserName: Schema.String,
  scopes: Schema.Array(Schema.String),
  connectedAt: Schema.Number,
});

export type LinearWorkspace = typeof LinearWorkspace.Type;

export const LinearStatus = Schema.Struct({
  /** The OAuth app's client ID, once saved. */
  clientId: Schema.NullOr(Schema.String),
  /** False when the app was saved without a webhook signing secret. */
  webhooks: Schema.Boolean,
  workspace: Schema.NullOr(LinearWorkspace),
  /** Where a mention or delegation starts a thread; null: the first project. */
  projectId: Schema.NullOr(Schema.String),
  /** When the last signed webhook arrived, to show that webhooks work. */
  lastEventAt: Schema.NullOr(Schema.Number),
  /** What to paste in Linear's app form, from this Api's origin. */
  callbackUrl: Schema.String,
  webhookUrl: Schema.String,
  /**
   * The webhook URL shown when the app was saved, so the one pasted in Linear;
   * null without an app or for one saved before this was kept. When it is not
   * webhookUrl, the deployment moved (a new domain) and the app's callback and
   * webhook URLs must be changed in Linear.
   */
  appWebhookUrl: Schema.NullOr(Schema.String),
});

export type LinearStatus = typeof LinearStatus.Type;

/** Linear client IDs and secrets: hex or word characters, no spaces. */
export const credentialProblem = (label: string, value: string): string | null => {
  const trimmed = value.trim();

  if (trimmed === "") return `Paste the ${label}.`;

  if (!/^[\w-]{8,200}$/.test(trimmed)) return `That does not look like a Linear ${label}.`;

  return null;
};
