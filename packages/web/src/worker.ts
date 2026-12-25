/**
 * The web Worker: serves the built app, `/config.json` so the browser learns
 * where the Api is at run time, and the Api itself under `/api` through a
 * service binding. With the Api on the web app's own origin, one Cloudflare
 * Access sign-in covers both, and the browser never makes a cross-origin call.
 * `/connect` hands that sign-in to the Mac app (see connectPage).
 * `/assets/*` are the built files, which the browser keeps (see keepAsset).
 * `/mac-download` redirects to the latest Mac app build. No other logic lives here.
 */
interface WebEnv {
  readonly API_URL: string;
  readonly API: Fetcher;
  readonly ASSETS: Fetcher;
}

const API_PREFIX = "/api";

/** Same as WEB_ORIGIN_HEADER in the contract; kept here so this Worker imports nothing. */
export const WEB_ORIGIN_HEADER = "x-farstep-origin";

/**
 * The public feed of signed, notarized Mac builds (the upstream MacReleases
 * bucket, `latest.json` names the zip). Every deployment uses the same app, so
 * self-hosters download it from here too. Read here, not in the browser, so the
 * feed needs no CORS.
 */
export const MAC_FEED = "https://pub-e168cc3b072647f4b76d030549553fb8.r2.dev";

export const MAC_DOWNLOAD = "/mac-download";

/** The zip that `latest.json` names: `{ "build": …, "file": "farstep-mac-140.zip", … }`. */
export const latestZip = (latestJson: string) =>
  /"file"\s*:\s*"([\w.-]+\.zip)"/.exec(latestJson)?.[1] ?? null;

const macDownload = async () => {
  const response = await fetch(`${MAC_FEED}/latest.json`, { cf: { cacheTtl: 300 } });
  const file = response.ok ? latestZip(await response.text()) : null;

  return file === null
    ? new Response("The Mac app download is not reachable right now. Try again later.\n", {
        status: 503,
      })
    : Response.redirect(`${MAC_FEED}/${file}`, 302);
};

/** The request as the Api Worker would see it on its own URL. */
export const toApiRequest = (request: Request, apiUrl: string) => {
  const url = new URL(request.url);
  const target = new URL(apiUrl);

  target.pathname = url.pathname.slice(API_PREFIX.length) || "/";
  target.search = url.search;

  const forwarded = new Request(target, request);

  // The Api builds callback URLs (MCP sign-in) from this; they must name the Api's own host.
  forwarded.headers.set("x-forwarded-host", target.host);
  // Sign-in (passkeys, OAuth, magic links) runs on the address the browser opened.
  forwarded.headers.set(WEB_ORIGIN_HEADER, url.origin);

  return forwarded;
};

const ASSETS_PREFIX = "/assets/";

/**
 * A built file has a hash of its content in its name, so the browser keeps it and never asks again.
 * A file that is not there (from before or after a deploy) gets the app's page as its answer: that
 * one must be an error and must not stay in the browser under the file's name.
 */
export const keepAsset = (response: Response) => {
  if (response.headers.get("content-type")?.startsWith("text/html") === true)
    return new Response("Not found\n", { status: 404, headers: { "cache-control": "no-store" } });

  if (!response.ok && response.status !== 304) return response;

  const kept = new Response(response.body, response);

  kept.headers.set("cache-control", "public, max-age=31536000, immutable");

  return kept;
};

const CONNECT_PATH = "/connect";

interface Handoff {
  readonly port: number;
  readonly state: string;
  readonly access: string;
  readonly web: string;
}

/** The handoff as JSON safe inside an inline <script>: no "<" can close it. */
const scriptJson = (handoff: Handoff) => JSON.stringify(handoff).replaceAll("<", "\\u003c");

/**
 * The Mac app's browser sign-in, like `cloudflared access login`. The app
 * listens on a one-time port of 127.0.0.1 and opens this page; Access signs the
 * browser in first. Connect sends the Access token (only this Worker sees it,
 * in a header) and the owner token (only the page sees it, in localStorage) to
 * that port, nowhere else. A browser that is not signed in to Farstep signs in
 * first: Access alone is not enough for the app. The click keeps another site from sending them
 * there unasked.
 */
export const connectPage = (url: URL, accessToken: string) => {
  const port = Number(url.searchParams.get("port") ?? "");
  const state = url.searchParams.get("state") ?? "";

  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{16,64}$/.test(state))
    return new Response("This link is not from the app.\n", { status: 400 });

  const handoff: Handoff = { port, state, access: accessToken, web: url.origin };

  // The dark colors of packages/design/src/Tokens.ts, by hand: this Worker imports nothing.
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Connect the app</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;background:#181918;color:#ededea}
main{max-width:420px;padding:32px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#b0b0aa;margin:0 0 24px}
button{font:inherit;font-weight:600;padding:10px 20px;border-radius:9px;border:0;background:#ededea;color:#171716;cursor:pointer}
</style></head><body><main>
<h1>Connect the app</h1>
<p id="text">Checking that you are signed in to Farstep here.</p>
<button id="go" type="button" hidden>Connect</button>
</main><script>
const handoff = ${scriptJson(handoff)};
const token = localStorage.getItem("farstep.token") ?? "";
const text = document.getElementById("text");
const go = document.getElementById("go");
// The app needs this browser's Farstep sign-in. Without one the person signs in first, and the
// web app brings the browser back here (Session.ts, continueConnect).
const signInFirst = () => {
  localStorage.setItem("farstep.connect", JSON.stringify({ path: location.pathname + location.search, at: Date.now() }));
  location.replace("/");
};
const check = async () => {
  if (token === "") return signInFirst();
  const answer = await fetch("${API_PREFIX}/claim", { method: "POST", headers: { authorization: "Bearer " + token } }).catch(() => null);
  if (answer !== null && (answer.status === 401 || answer.status === 403)) return signInFirst();
  if (answer === null || !answer.ok) {
    text.textContent = "Farstep did not answer. Reload this page to try again.";
    return;
  }
  text.textContent = "The app on this Mac asked to sign in as you. Connect only if you just pressed Sign in with browser there.";
  go.hidden = false;
};
check();
go.addEventListener("click", () => {
  const query = new URLSearchParams({
    state: handoff.state,
    access: handoff.access,
    web: handoff.web,
    token,
  });
  text.textContent = "Connecting. You can close this tab when the app says it is signed in.";
  location.assign("http://127.0.0.1:" + handoff.port + "/callback?" + query);
});
</script></body></html>`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    },
  });
};

export default {
  fetch: (request: Request, env: WebEnv) => {
    const { pathname } = new URL(request.url);

    if (pathname === "/config.json")
      return Response.json(
        { apiUrl: API_PREFIX, sandboxUrl: env.API_URL },
        { headers: { "cache-control": "no-store" } },
      );

    if (pathname === CONNECT_PATH)
      return connectPage(
        new URL(request.url),
        request.headers.get("cf-access-jwt-assertion") ?? "",
      );

    if (pathname === MAC_DOWNLOAD) return macDownload();

    if (pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`))
      return env.API.fetch(toApiRequest(request, env.API_URL));

    if (pathname.startsWith(ASSETS_PREFIX)) return env.ASSETS.fetch(request).then(keepAsset);

    return env.ASSETS.fetch(request);
  },
};
