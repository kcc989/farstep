import type { NetworkSecret, SecretHeader } from "./Environment.ts";

/** The rules of network secrets: which requests get one, and what may be saved. */

/** A host, or all below one: `*.example.com`. Not all of a top level such as `*.com`. */
const HOST = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

const notHost = (host: string) =>
  `"${host}" is not a website. Write one such as api.example.com or *.example.com.`;

/** The first of these allowed hosts that matches no request, in words for the person; else null. */
export const hostProblem = (hosts: ReadonlyArray<string>): string | null => {
  const wrong = hosts.find((host) => !HOST.test(host.toLowerCase()));

  return wrong === undefined ? null : notHost(wrong);
};

const NAME = /^[A-Z_][A-Z0-9_]*$/;

const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

const PATH = /^\/[^\s?#%\\]*$/;

/** All that a header can carry as it is. */
const PRINTABLE = /^[\x20-\x7e]*$/;

export const VALUE_LIMIT = 16_000;

export const hostsOf = ({ host, otherHosts = [] }: NetworkSecret): ReadonlyArray<string> => [
  host,
  ...otherHosts,
];

export const headersOf = ({
  header,
  moreHeaders = [],
  name,
  template,
}: NetworkSecret): ReadonlyArray<SecretHeader> => [{ header, template, key: name }, ...moreHeaders];

/** `*.example.com` matches subdomains of example.com, not example.com itself. */
export const hostMatches = (host: string, pattern: string) => {
  const lower = host.toLowerCase();
  const rule = pattern.toLowerCase().trim();

  if (rule.startsWith("*.")) return lower.endsWith(rule.slice(1)) && lower.length > rule.length - 1;

  return lower === rule;
};

/** `/api/v1` has `/api/v1` and `/api/v1/users` under it, and not `/api/v10`. */
const isUnder = (path: string, prefix: string) =>
  path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

/**
 * Whether a request to this address gets the secret. A server can read `%2F` or `%5C` as a slash, and
 * so take `/api/v1/..%2Fadmin` for another path: such a request does not count as under a path.
 */
export const goesTo = (secret: NetworkSecret, url: URL) => {
  const { paths = [] } = secret;

  if (!hostsOf(secret).some((host) => hostMatches(url.hostname, host))) return false;

  return (
    paths.length === 0 ||
    (!/%(?:2f|5c|25)/i.test(url.pathname) && paths.some((path) => isUnder(url.pathname, path)))
  );
};

/** The value of a header from the words before the key: "Bearer" gives "Bearer {secret}". */
export const templateOf = (prefix: string) => {
  const words = prefix.trim();

  // The whole value, for an API that wants something after the key too.
  if (/\{secret\}|\{basic:/.test(words)) return words;

  return /[A-Za-z0-9]$/.test(words) ? `${words} {secret}` : `${words}{secret}`;
};

/** The words before the key. A value of another form is given whole. */
export const prefixOf = (template: string) => {
  const words = template.replace(/ ?\{secret\}$/, "");

  return templateOf(words) === template ? words : template;
};

/** The user name of a header for HTTP basic; null for another one. */
export const basicUserOf = (template: string) =>
  /^Basic \{basic:([^}]*)\}$/.exec(template)?.[1] ?? null;

export const basicTemplate = (user: string) => `Basic {basic:${user.trim()}}`;

/** A request as it leaves Farstep, with dots for the key. */
export const curlOf = (secret: NetworkSecret) => {
  const { host, paths = [] } = secret;
  const address = `https://${host.replace(/^\*\./, "www.")}${paths[0] ?? "/"}`;

  const lines = headersOf(secret).map(
    ({ header, template }) =>
      `  -H "${header}: ${template.replaceAll(/\{secret\}|\{basic:[^}]*\}/g, "••••••••")}"`,
  );

  return [`curl ${address}`, ...lines].join(" \\\n");
};

/** What is wrong with where a secret goes, in words for the person; null when it can be saved. */
export const secretProblem = (secret: NetworkSecret): string | null => {
  const { name, paths = [] } = secret;
  const headers = headersOf(secret);

  if (!NAME.test(name)) return "Give the secret a name such as STRIPE_API_KEY.";

  const host = hostsOf(secret).find((item) => !HOST.test(item));

  if (host !== undefined)
    return host === "" ? "Add a website, such as api.example.com." : notHost(host);

  const path = paths.find((item) => !PATH.test(item));

  if (path !== undefined) return `"${path}" is not a path. Write one such as /api/v1/.`;

  for (const { header, key, template } of headers) {
    if (!HEADER.test(header))
      return `"${header}" is not a header name. Use the one from the API's docs, such as X-API-Key.`;

    if (!PRINTABLE.test(template) || !/\{secret\}|\{basic:[^}]*\}/.test(template))
      return `The value of ${header} has no place for the key.`;

    if (key !== name && !key.startsWith(`${name}/`)) return `The header ${header} has no key.`;
  }

  const names = headers.map(({ header }) => header.toLowerCase());
  const twice = headers.find((_, index) => names.indexOf(names[index] ?? "") !== index);

  if (twice !== undefined) return `${twice.header} is there twice.`;

  return new Set(headers.map(({ key }) => key)).size < headers.length
    ? "Two headers have the same key."
    : null;
};

/** What is wrong with a key that was pasted. It never repeats the key. */
export const valueProblem = (value: string): string | null => {
  if (value.trim() === "") return "Paste the key.";

  if (value.length > VALUE_LIMIT) return "This is too long for a key in a header.";

  return PRINTABLE.test(value.trim())
    ? null
    : "This has line breaks or signs that a header cannot carry. Copy only the key.";
};

/**
 * The secret as it is saved: an app from before the optional fields leaves them out, and must not open
 * a key for more paths, or lose a header, when it saves something else.
 */
export const keptParts = (
  next: NetworkSecret,
  before: NetworkSecret | undefined,
): NetworkSecret => {
  if (before === undefined || before.host !== next.host) return next;

  const { header: _header, host: _host, name: _name, template: _template, ...parts } = before;

  return { ...parts, ...next };
};

/**
 * The keys that need a value again before `next` takes the place of `before`. Nobody can read a
 * stored value, so it may not go to a host of someone's choice.
 */
export const needsValue = (
  next: NetworkSecret,
  before: NetworkSecret | undefined,
): ReadonlyArray<string> => {
  const known = before === undefined ? [] : hostsOf(before);
  const moved = hostsOf(next).some((host) => !known.includes(host));
  const stored = before === undefined ? [] : headersOf(before).map(({ key }) => key);

  return headersOf(next).flatMap(({ key }) => (moved || !stored.includes(key) ? [key] : []));
};
