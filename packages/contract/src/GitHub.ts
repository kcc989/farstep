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
  /** This Api's public origin now. */
  apiUrl: Schema.String,
  /**
   * The Api origin the App's webhook, callback and setup URLs name (the origin
   * when it was made); null without an App or for an App made before this was
   * kept. When it is not apiUrl, the deployment moved (a new domain) and the App's
   * URLs must be changed on GitHub.
   */
  appApiUrl: Schema.NullOr(Schema.String),
});

export type GitHubStatus = typeof GitHubStatus.Type;

/** A repository on GitHub, as GitHub describes it. */
export const GitHubRepository = Schema.Struct({
  /** owner/name, in GitHub's own spelling. */
  slug: Schema.String,
  defaultBranch: Schema.String,
  private: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  /** When someone last pushed, in Unix ms. */
  pushedAt: Schema.NullOr(Schema.Number),
});

export type GitHubRepository = typeof GitHubRepository.Type;

/** The repositories the App may use, the last pushed first. */
export const GitHubRepositories = Schema.Struct({
  repositories: Schema.Array(GitHubRepository),
  /** Accounts with more repositories than were read: look the others up by name. */
  truncated: Schema.Array(Schema.String),
  /** Accounts GitHub did not answer for. */
  failed: Schema.Array(Schema.String),
});

export type GitHubRepositories = typeof GitHubRepositories.Type;

/** One repository found by name. */
export const GitHubLookup = Schema.Struct({
  repository: GitHubRepository,
  /** The App may push to it. False: a public repository agents can only read. */
  connected: Schema.Boolean,
});

export type GitHubLookup = typeof GitHubLookup.Type;

/** The owner/name in what a person typed or pasted (a GitHub URL also works), or null. */
export const slugIn = (text: string): string | null => {
  const path = text
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/^git@github\.com:/i, "")
    .replace(/[?#].*$/, "");

  const [owner = "", name = ""] = path.split("/");
  const slug = `${owner}/${name.replace(/\.git$/, "")}`;

  return loginProblem(owner) === null && /^[\w.-]*[\w-][\w.-]*$/.test(slug.slice(owner.length + 1))
    ? slug
    : null;
};

/** A default App name that is free on GitHub: names there are global, so add a short suffix. */
export const defaultAppName = (random: () => number = Math.random) =>
  `Farstep ${Math.floor(random() * 0x10000)
    .toString(16)
    .padStart(4, "0")}`;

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
