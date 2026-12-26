/**
 * Loaded into Alchemy by scripts/local-server.ts: no request leaves this machine. So a real token
 * of the person, or one that a proxy adds, can make or change nothing in an account.
 */
const send = globalThis.fetch;

const GATEWAY = /^\/client\/v4\/accounts\/[^/]+\/ai-gateway\/gateways\/([^/]+)$/;

const here = new Set(["localhost", "127.0.0.1", "[::1]"]);

const local = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);

  if (here.has(url.hostname)) return send(input, init);

  // The one thing that `alchemy dev` asks Cloudflare for. The gateway is there already.
  const gateway = url.hostname === "api.cloudflare.com" ? GATEWAY.exec(url.pathname)?.[1] : null;

  if (gateway)
    return Response.json({ success: true, errors: [], messages: [], result: { id: gateway } });

  return Response.json(
    {
      success: false,
      errors: [{ code: 10000, message: `The local server asks nothing of ${url.hostname}.` }],
      messages: [],
      result: null,
    },
    { status: 403 },
  );
};

globalThis.fetch = Object.assign(local, { preconnect: send.preconnect });
