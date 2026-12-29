import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EnvironmentId } from "./Ids.ts";

/** One more header of a network secret, with a value of its own. */
export const SecretHeader = Schema.Struct({
  header: Schema.String,
  template: Schema.String,
  /** The name of its value in `secretValues`: the secret's name, "/" and a word of its own. */
  key: Schema.String,
});

export type SecretHeader = typeof SecretHeader.Type;

/**
 * Where a network secret goes on a request to a listed host. The rules are in Secrets.ts. An app
 * from before the optional fields leaves them out, and a saved secret then keeps what it has.
 */
export const NetworkSecret = Schema.Struct({
  name: Schema.String,
  /** Host the secret is added for, such as api.github.com. Globs like *.example.com work. */
  host: Schema.String,
  /** Header that carries the secret, such as authorization. */
  header: Schema.String,
  /** Template for the header value. `{secret}` is replaced, for example "Bearer {secret}". */
  template: Schema.String,
  /** The same key goes to these hosts too. */
  otherHosts: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Only requests under these paths get it, such as /api/v1/. None: all of them. */
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
  moreHeaders: Schema.optionalKey(Schema.Array(SecretHeader)),
});

export type NetworkSecret = typeof NetworkSecret.Type;

/** How much of the internet a container reaches. See Network.ts for the rules. */
export const NetworkAccess = Schema.Literals(["none", "limited", "full"]);

export type NetworkAccess = typeof NetworkAccess.Type;

/**
 * How large a workspace is. The names are Cloudflare's instance types, but all "standard"
 * workspaces have 4 vCPU (Box.ts, `instanceFor`).
 */
export const WorkspaceSize = Schema.Literals([
  "basic",
  "standard-1",
  "standard-2",
  "standard-3",
  "standard-4",
]);

export type WorkspaceSize = typeof WorkspaceSize.Type;

/** The CPU of "standard-4" with a third of its memory: idle CPU is free, idle memory is not. */
export const DEFAULT_SIZE: WorkspaceSize = "standard-1";

/** What each size has: https://developers.cloudflare.com/containers/platform/limits/ */
export const SIZE_LABEL = {
  basic: "1/4 vCPU, 1 GB memory, 4 GB disk",
  "standard-1": "4 vCPU, 4 GB memory, 8 GB disk",
  "standard-2": "4 vCPU, 6 GB memory, 12 GB disk",
  "standard-3": "4 vCPU, 8 GB memory, 16 GB disk",
  "standard-4": "4 vCPU, 12 GB memory, 20 GB disk",
} as const satisfies Record<WorkspaceSize, string>;

/** Every deployment has one workspace image (FARSTEP_WORKSPACE_IMAGE). Projects add to it with a setup script. */
export const WORKSPACE_IMAGE_NAME = "farstep/workspace";

/** An environment is a template: size, setup script, variables, network access, secrets. */
export const Environment = Schema.Struct({
  id: EnvironmentId,
  name: Schema.String,
  /** Always WORKSPACE_IMAGE_NAME. Mac apps from before the size setting cannot read an environment without it. */
  image: Schema.String,
  size: WorkspaceSize.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SIZE))),
  setupScript: Schema.String,
  /** Environment variables in .env format. Agents can read them; use a secret for keys. */
  envVars: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  network: NetworkAccess.pipe(Schema.withDecodingDefaultKey(Effect.succeed("limited"))),
  /** Limited only: also allow the package-manager list in Network.ts. */
  packageManagers: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  /** Limited only: hosts beyond the package-manager list. */
  allowedHosts: Schema.Array(Schema.String),
  /** Limited only: the web fetch tool also reads pages of other hosts that were named to it. */
  webPages: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  /** Secret values are write-only; clients see names and hosts only. */
  secrets: Schema.Array(NetworkSecret),
});

export type Environment = typeof Environment.Type;

/** What the last setup run left in the setup cache, if it is still fresh. */
export const SetupCache = Schema.Struct({
  builtAt: Schema.Number,
  bytes: Schema.Number,
});

export type SetupCache = typeof SetupCache.Type;

/** A setup cache is used for two days, as on Claude Code on the web. */
export const SETUP_CACHE_TTL_MS = 2 * 24 * 60 * 60 * 1000;

/** Names Farstep sets itself: the proxy CA, the GitHub placeholder and the vendor sign-ins. */
const RESERVED = new Set([
  "PATH",
  "HOME",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "GIT_TERMINAL_PROMPT",
  "GH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "IS_SANDBOX",
]);

export interface EnvVar {
  readonly name: string;
  readonly value: string;
}

export interface ParsedEnv {
  readonly vars: ReadonlyArray<EnvVar>;
  readonly errors: ReadonlyArray<string>;
}

const ESCAPES = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

const unescapeDouble = (value: string) =>
  value.replaceAll(/\\([nrt"\\$])/g, (_match, char: string) => ESCAPES.get(char) ?? char);

/**
 * Parse .env text: one KEY=value per line, `#` comments, optional `export`.
 * A value in matching quotes can span lines; in an unquoted value ` #` starts a comment.
 * A later line wins over an earlier one with the same name.
 */
export const parseEnv = (text: string): ParsedEnv => {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const vars = new Map<string, string>();
  const errors: Array<string> = [];

  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? "").trim();

    if (line === "" || line.startsWith("#")) continue;

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);

    if (match === null) {
      errors.push(`Line ${index + 1}: write NAME=value.`);
      continue;
    }

    const name = match[1] ?? "";
    let rest = match[2] ?? "";
    const quote = rest[0];

    if (RESERVED.has(name)) {
      errors.push(`Line ${index + 1}: Farstep sets ${name} itself.`);
      continue;
    }

    if (quote === '"' || quote === "'") {
      const start = index;
      let body = rest.slice(1);

      while (!body.includes(quote) && index + 1 < lines.length) {
        index++;
        body = `${body}\n${lines[index] ?? ""}`;
      }

      const end = body.indexOf(quote);

      if (end < 0) {
        errors.push(`Line ${start + 1}: the quote is never closed.`);
        continue;
      }

      rest = body.slice(0, end);
      vars.set(name, quote === '"' ? unescapeDouble(rest) : rest);
      continue;
    }

    vars.set(name, rest.replace(/\s+#.*$/, "").trim());
  }

  return { vars: [...vars].map(([name, value]) => ({ name, value })), errors };
};
