/**
 * Sends the Cloudflare requests of this process to the test guard. `scripts/test-deploy.ts` loads
 * it, and gives it to each command that it starts (BUN_OPTIONS), so Alchemy and the checks need no
 * change. Without FARSTEP_TEST_GUARD and FARSTEP_TEST_KEY it does nothing.
 */
import { KEY_HEADER } from "./protocol.ts";

const CLOUDFLARE = "https://api.cloudflare.com/client/v4/";

const real = globalThis.fetch;

const toGuard = async (input: string | URL | Request, init?: RequestInit) => {
  const guard = process.env["FARSTEP_TEST_GUARD"] ?? "";
  const key = process.env["FARSTEP_TEST_KEY"] ?? "";
  const address = input instanceof Request ? input.url : String(input);

  if (guard === "" || key === "" || !address.startsWith(CLOUDFLARE)) return real(input, init);

  const asked = new Request(input, init);
  const { pathname, search } = new URL(address);
  const headers = new Headers(asked.headers);

  headers.set(KEY_HEADER, key);

  const reads = asked.method === "GET" || asked.method === "HEAD";

  return real(new URL(`${pathname}${search}`, guard), {
    method: asked.method,
    headers,
    body: reads ? null : await asked.arrayBuffer(),
    signal: asked.signal,
  });
};

/** Also when a command loads this file by itself. */
export const guarded = Object.assign(toGuard, { preconnect: real.preconnect });

globalThis.fetch = guarded;
