import { randomBytes } from "node:crypto";
import * as Schema from "effect/Schema";

/**
 * A small Worker that asks the models of Workers AI for the eval of auto mode. A run on GitHub has
 * no Cloudflare token, but a test deployment may use the AI binding (docs/test-deployments.md).
 * It answers as Cloudflare's own API does, and only with the key of this run.
 */
const CODE = `export default {
  async fetch(request, env) {
    if (request.method === "GET") return new Response("ok");
    if (request.headers.get("authorization") !== "Bearer " + env.KEY)
      return new Response("no", { status: 403 });
    const model = decodeURIComponent(new URL(request.url).pathname.slice(1));
    try {
      return Response.json({ result: await env.AI.run(model, await request.json()) });
    } catch (error) {
      const message = String(error?.message ?? error);
      return Response.json({
        result: null,
        errors: [{ code: Number(/\\b(\\d{4,5}):/.exec(message)?.[1] ?? 0), message }],
      });
    }
  },
};
`;

const Subdomain = Schema.fromJsonString(
  Schema.Struct({ result: Schema.Struct({ subdomain: Schema.String }) }),
);

interface Target {
  /** The address of the account in Cloudflare's API. */
  readonly account: string;
  readonly token: string;
  /** A name of the test deployment, so its removal takes this Worker too. */
  readonly name: string;
}

export const putEvalWorker = async ({ account, name, token }: Target) => {
  const key = randomBytes(24).toString("hex");
  const form = new FormData();

  form.append(
    "metadata",
    JSON.stringify({
      main_module: "worker.js",
      compatibility_date: "2026-12-01",
      bindings: [
        { type: "ai", name: "AI" },
        { type: "secret_text", name: "KEY", text: key },
      ],
    }),
  );
  form.append(
    "worker.js",
    new File([CODE], "worker.js", { type: "application/javascript+module" }),
  );

  const send = async (path: string, init: RequestInit) => {
    const response = await fetch(`${account}/workers/${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}` },
    });

    if (!response.ok)
      throw new Error(`Cloudflare refused ${path}: ${response.status} ${await response.text()}`);

    return response.text();
  };

  await send(`scripts/${name}`, { method: "PUT", body: form });
  await send(`scripts/${name}/subdomain`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });

  const { result } = Schema.decodeUnknownSync(Subdomain)(
    await send("subdomain", { method: "GET" }),
  );

  return { key, address: `https://${name}.${result.subdomain}.workers.dev` };
};
