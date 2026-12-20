import * as Schema from "effect/Schema";

/**
 * The GitHub integration: one GitHub App per deployment, made from a manifest
 * in Settings > Integrations and installed on the accounts whose repositories
 * agents may use. The server keeps the App's private key; containers never see
 * a token, because Egress adds a short-lived installation token to each request.
 */

/** The GitHub App this deployment made. */
export const GitHubAppInfo = Schema.Struct({
  appId: Schema.Number,
  slug: Schema.String,
  name: Schema.String,
  /** The App's page on GitHub. */
  htmlUrl: Schema.String,
  /** The account that owns the App. */
  owner: Schema.String,
  createdAt: Schema.Number,
});

export type GitHubAppInfo = typeof GitHubAppInfo.Type;

/** One account the App is installed on. */
export const GitHubInstallation = Schema.Struct({
  id: Schema.Number,
  account: Schema.String,
  accountType: Schema.Literals(["User", "Organization"]),
  /** all: every repository of the account; selected: only the ones picked on GitHub. */
  repositorySelection: Schema.Literals(["all", "selected"]),
  /** Where the owner changes the installation's repositories or removes it. */
  manageUrl: Schema.String,
  suspended: Schema.Boolean,
});

export type GitHubInstallation = typeof GitHubInstallation.Type;

export const GitHubStatus = Schema.Struct({
  app: Schema.NullOr(GitHubAppInfo),
  installations: Schema.Array(GitHubInstallation),
  /** When the installation list was last read from GitHub. */
  checkedAt: Schema.NullOr(Schema.Number),
  /** When the last webhook delivery arrived, to show that webhooks work. */
  lastEventAt: Schema.NullOr(Schema.Number),
});

export type GitHubStatus = typeof GitHubStatus.Type;

/** GitHub App names: at most 34 characters, letters, digits, spaces and `-`. */
export const appNameProblem = (name: string): string | null => {
  const trimmed = name.trim();

  if (trimmed === "") return "Give the App a name.";

  if (trimmed.length > 34) return "GitHub allows at most 34 characters.";

  if (!/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(trimmed))
    return "Use letters, digits, spaces and dashes only.";

  return null;
};

/** GitHub logins: letters, digits and single dashes. */
export const loginProblem = (login: string): string | null =>
  /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login.trim())
    ? null
    : "That is not a GitHub account name.";
