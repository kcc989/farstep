import * as Config from "effect/Config";

/**
 * Deploy-time settings from the environment (`.env`, which `bun run setup`
 * writes, or CI variables). See docs/self-host.md.
 *
 * Read at deploy time only. In a Worker, `process` may be missing, which is
 * fine: no runtime code depends on these values.
 */
const read = (name: string) => (globalThis.process?.env?.[name] ?? "").trim();

/**
 * The name every Cloudflare resource of a deployment starts with: the stack
 * name in alchemy.run.ts (Workers become `<name>-api-<stage>-<id>`), the
 * Artifacts namespace and the Access applications. FARSTEP_NAME changes it.
 * New deployments default to "Farstep". A deployment made under another name
 * keeps it (a repo variable in CI), because a new name is a new stack: it would
 * deploy fresh resources beside the old ones and leave their data behind.
 */
export const STACK_NAME = /^[A-Za-z][A-Za-z0-9-]{0,30}$/.test(read("FARSTEP_NAME"))
  ? read("FARSTEP_NAME")
  : "Farstep";

/** The lower-case prefix Cloudflare resource names use. */
export const RESOURCE_PREFIX = STACK_NAME.toLowerCase();

/**
 * The Artifacts namespace of a deployment's memory or code. Alchemy puts the stage in the
 * names it makes, but not in this one, so a test stage would read and write what production
 * stored. Production's name has no stage: the data of every deployment is already there.
 * The stage goes last, so that no other FARSTEP_NAME can give the same name.
 */
export const artifactsNamespace = (prefix: string, kind: "code" | "memory", stage: string) =>
  stage === "prod" ? `${prefix}-${kind}` : `${prefix}-${kind}-${stage.toLowerCase()}`;

/** Must be the version of the installed `@cloudflare/sandbox`: its server is in the image. */
export const SANDBOX_SOURCE = "docker.io/cloudflare/sandbox:0.12.1";

/**
 * Finished images in the account's own registry, by digest. `bun run setup`
 * builds them in the account and sets both, so the deploy needs no Docker. When
 * they are empty (CI), Alchemy builds and copies the images with Docker.
 */
export const WORKSPACE_IMAGE = read("FARSTEP_WORKSPACE_IMAGE");

export const SANDBOX_IMAGE = read("FARSTEP_SANDBOX_IMAGE") || SANDBOX_SOURCE;

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A bare hostname from a value that may carry a scheme or path; undefined when it is not one. */
export const toHostname = (raw: string) => {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");

  return HOSTNAME.test(value) ? value : undefined;
};

const domain = (name: string) =>
  Config.String(name).pipe(Config.withDefault(""), Config.map(toHostname));

/**
 * Optional custom domains, on a zone already in the same Cloudflare account.
 * FARSTEP_DOMAIN is where people open the app (the web Worker, which also
 * serves the Api at /api). FARSTEP_API_DOMAIN is the Api's own host, used for
 * MCP sign-in callbacks, the MCP Apps sandbox and the desktop apps; unset, it
 * stays on workers.dev. Unset leaves domains unmanaged, so a domain added in
 * the dashboard stays.
 */
export const WEB_DOMAIN = domain("FARSTEP_DOMAIN");

export const API_DOMAIN = domain("FARSTEP_API_DOMAIN");

/**
 * The sender of sign-in emails (magic links and invites), e.g.
 * "Farstep <signin@example.com>". Its domain must be set up for sending in
 * Cloudflare Email Service. Empty turns magic links off: people then sign in
 * with a passkey or OAuth, and invites are links the admin passes on.
 */
export const EMAIL_FROM = read("FARSTEP_EMAIL_FROM");

/** When the project chat cuts its oldest turns, and what stays then, in tokens. Empty: the defaults of `lib/Turns.ts`. */
export const RECENT_OVER = read("FARSTEP_RECENT_OVER");

export const RECENT_KEEP = read("FARSTEP_RECENT_KEEP");

/** The address part of a sender like `Name <a@b.c>`. */
export const senderAddress = (from: string) => /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
