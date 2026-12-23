/**
 * What a deploy step may ask Cloudflare for with the connected account's token.
 *
 * The token can change every Worker in the account, so without this a deploy step could
 * replace a Worker of Farstep's own, or bind its storage, and reach what Farstep keeps.
 * Everything else in the account is the project's to change.
 */

const HOST = "api.cloudflare.com";

/** Alchemy keeps the state of its deploys here, with the secrets of Farstep's Workers in it. */
const STATE_STORE = "alchemy-state-store";

/** The parts of an upload that Cloudflare reads settings from. The others are the project's code. */
const SETTINGS_PARTS = new Set(["metadata", "settings"]);

/** Resources with an id in their address, whose name only Cloudflare can tell. */
const BY_ID =
  /^\/client\/v4\/accounts\/[^/]+\/(?:workers\/workers|workers\/domains|containers\/applications)\/[^/]+/;

/** Questions that reach what every Worker of the account stored or logged. */
const ACCOUNT_WIDE =
  /^\/client\/v4\/accounts\/[^/]+\/workers\/(?:durable_objects|observability\/telemetry)\//;

export interface Own {
  /** The start of every resource name (FARSTEP_NAME). */
  readonly prefix: string;
  readonly stage: string;
  /** Farstep's custom domains, if it has any. */
  readonly domains: ReadonlyArray<string>;
}

export interface Asked {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: ArrayBuffer | null;
}

const escaped = (text: string) => text.replace(/[^a-z0-9]/g, "\\$&");

/** Tells the names of Farstep's own resources. */
export const namesOf = (own: Pick<Own, "prefix" | "stage">) => {
  const pattern = new RegExp(
    `^${escaped(own.prefix.toLowerCase())}-[a-z0-9-]+-${escaped(own.stage.toLowerCase())}-[a-z0-9]+$`,
  );

  return (name: string) => {
    const text = name.toLowerCase();

    return text === STATE_STORE || pattern.test(text);
  };
};

/** Whether a route such as `*.example.com/*` takes requests of one of the domains. */
const covers = (route: string, domains: ReadonlyArray<string>) => {
  const host = route
    .toLowerCase()
    .replace(/^[a-z*]+:\/\//, "")
    .replace(/[/:?].*$/, "");

  if (host === "") return false;

  const pattern = new RegExp(`^${host.split("*").map(escaped).join(".*")}$`);

  return domains.some((domain) => pattern.test(domain.toLowerCase()));
};

/**
 * Every string in a JSON text, as written and as read: a name with escapes in it, or a
 * key given twice, must not pass. Null when the text is not JSON.
 */
const stringsIn = (text: string) => {
  try {
    const both = `${text}\n${JSON.stringify(JSON.parse(text))}`;

    return [...both.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1] ?? "");
  } catch {
    return null;
  }
};

/** The strings of a request's settings. Null when they cannot be read. */
const settingsOf = async ({ headers, body }: Asked) => {
  if (body === null || body.byteLength === 0) return [];

  const type = headers.get("content-type") ?? "";

  // Only what can be read here goes on.
  if ((headers.get("content-encoding") ?? "identity") !== "identity") return null;

  if (!/^multipart\/form-data/i.test(type)) return stringsIn(new TextDecoder().decode(body)) ?? [];

  const form = await new Response(body, { headers: { "content-type": type } })
    .formData()
    .catch(() => null);

  if (form === null) return null;

  const found: Array<string> = [];

  for (const [name, part] of form.entries()) {
    if (!SETTINGS_PARTS.has(name.toLowerCase())) continue;

    const strings = stringsIn(await new Response(part).text());

    if (strings === null) return null;

    found.push(...strings);
  }

  return found;
};

const OWN = "a deploy cannot change or read Farstep's own resources";

/**
 * Why a request may not go to Cloudflare, or null when it may. `lookup` reads the resource
 * at an address, and gives its JSON text, or null when there is none.
 */
export const refusal = async (
  asked: Asked,
  own: Own,
  lookup: (url: string) => Promise<string | null>,
): Promise<string | null> => {
  const url = new URL(asked.url);

  if (url.protocol !== "https:" || url.hostname !== HOST || url.port !== "")
    return `the token goes only to ${HOST}`;

  const isOwn = namesOf(own);
  const changes = asked.method !== "GET" && asked.method !== "HEAD";
  let segments: ReadonlyArray<string>;

  try {
    segments = url.pathname.split("/").map(decodeURIComponent);
  } catch {
    return "the address cannot be read";
  }

  // A decoded slash would make this read another address than Cloudflare does.
  if (segments.some((segment) => /[/\\]/.test(segment) && isOwn(segment.split(/[/\\]/)[0] ?? "")))
    return OWN;

  if (segments.some(isOwn) || [...url.searchParams.values()].some(isOwn)) return OWN;

  const prefix = own.prefix.toLowerCase();

  if (
    segments.some((segment) => segment === "artifacts" || segment === "ai-gateway") &&
    segments.some((segment) => segment.toLowerCase().startsWith(prefix))
  )
    return OWN;

  if (!changes) return null;

  if (segments.includes("tokens")) return "a deploy cannot make or change API tokens";

  // Farstep's own address is on it.
  if (/^\/client\/v4\/accounts\/[^/]+\/workers\/subdomain\/?$/.test(url.pathname))
    return "a deploy cannot change the account's workers.dev subdomain";

  if (ACCOUNT_WIDE.test(url.pathname)) return OWN;

  const strings = await settingsOf(asked);

  if (strings === null) return "the settings in the request cannot be read";

  if (strings.some(isOwn)) return OWN;

  const routes = segments.includes("routes") || segments.includes("domains");

  if (routes && strings.some((text) => covers(text, own.domains))) return OWN;

  const byId = BY_ID.exec(url.pathname)?.[0];

  if (byId === undefined) return null;

  const found = await lookup(`https://${HOST}${byId}`);
  const names = found === null ? [] : stringsIn(found);

  if (names === null) return "Cloudflare did not say what the request changes";

  return names.some((text) => isOwn(text) || (routes && covers(text, own.domains))) ? OWN : null;
};
