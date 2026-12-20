import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { EnvironmentId } from "./Ids.ts";

/** Where a network secret goes on a request to a listed host. */
export const NetworkSecret = Schema.Struct({
  name: Schema.String,
  /** Host the secret is added for, such as api.github.com. Globs like *.example.com work. */
  host: Schema.String,
  /** Header that carries the secret, such as authorization. */
  header: Schema.String,
  /** Template for the header value. `{secret}` is replaced, for example "Bearer {secret}". */
  template: Schema.String,
});

export type NetworkSecret = typeof NetworkSecret.Type;

/** How much of the internet a container reaches. See Network.ts for the rules. */
export const NetworkAccess = Schema.Literals(["none", "limited", "full"]);

export type NetworkAccess = typeof NetworkAccess.Type;

/** An environment is a template: image, setup script, variables, network access, secrets. */
export const Environment = Schema.Struct({
  id: EnvironmentId,
  name: Schema.String,
  image: Schema.String,
  setupScript: Schema.String,
  /** Environment variables in .env format. Agents can read them; use a secret for keys. */
  envVars: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  network: NetworkAccess.pipe(Schema.withDecodingDefaultKey(Effect.succeed("limited"))),
  /** Limited only: also allow the package-manager list in Network.ts. */
  packageManagers: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  /** Limited only: hosts beyond the package-manager list. */
  allowedHosts: Schema.Array(Schema.String),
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
