/**
 * How a Cloudflare sign-in finds its way back. Cloudflare returns people only to addresses that the
 * OAuth client names, and each Farstep has its own. So Cloudflare returns to one page of the docs
 * site (packages/docs, `oauth/cloudflare`), and `state` tells that page which Farstep to go on to.
 * No imports: that page ships this file to the browser.
 */

/** The page of the docs site, exactly as the OAuth client has it. */
export const CLOUDFLARE_RETURN_URL = "https://docs.farstep.dev/oauth/cloudflare/";

/** Where the page sends people, under the Api of their own Farstep. */
export const CLOUDFLARE_CALLBACK_PATH = "/cloudflare/callback";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `state`: the one-time key of the sign-in, then the origin to go back to. */
export const signInState = (nonce: string, origin: string) =>
  `${nonce}.${btoa(origin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;

/** The one-time key in a `state`. */
export const nonceOf = (state: string) => state.split(".")[0] ?? "";

/** The Farstep a `state` names, or null when it is not a plain https origin (or localhost). */
export const originOf = (state: string): string | null => {
  const encoded = state.split(".")[1] ?? "";

  if (!/^[\w-]+$/.test(encoded)) return null;

  let text = "";

  try {
    text = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return null;
  }

  if (!URL.canParse(text)) return null;

  const url = new URL(text);
  const safe = url.protocol === "https:" || (url.protocol === "http:" && LOCAL.has(url.hostname));

  // Only an origin: a path, a query or a user name could make the address look like another one.
  return safe && url.origin === text ? text : null;
};
