import {
  CloudflareConnected,
  CloudflareCost,
  CloudflareStatus,
} from "@farstep/contract/Cloudflare";
import { DurableObject } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type CloudflareError, wantsToken } from "../lib/CloudflareAccount.ts";
import * as Vault from "../lib/Vault.ts";
import { refusal } from "../lib/VaultGuard.ts";

/**
 * The Vault Worker: the only one with the Cloudflare tokens (lib/Vault.ts). It has no address,
 * and only the Api is bound to it. No answer has a token in it. A deploy step's request comes
 * through here to get its token, after a check of what it changes (lib/VaultGuard.ts).
 *
 * Plain async code, like the Ci Worker: the entry is a few lines around Effect programs.
 */

interface Env {
  readonly VAULT: DurableObjectNamespace<TokenVault>;
  readonly VAULT_KEY: string;
  readonly FARSTEP_NAME: string;
  readonly FARSTEP_ACCOUNT_NAME: string;
  readonly FARSTEP_DOMAIN: string;
  readonly FARSTEP_API_DOMAIN: string;
  readonly ALCHEMY_CLOUDFLARE_ACCOUNT_ID: string;
  readonly ALCHEMY_STAGE: string;
  /** scripts/setup.ts puts these two here through Cloudflare's API. Alchemy does not know them. */
  readonly FARSTEP_USAGE_TOKEN?: string;
  readonly FARSTEP_DEPLOY_TOKEN?: string;
}

/** Runs one operation: 200 with the answer, or 422 with what the person must know. */
const reply = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  program: Effect.Effect<S["Type"], CloudflareError>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.flatMap((value) =>
        Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(Effect.orDie),
      ),
      Effect.map((body) => new Response(body)),
      Effect.catchTag("CloudflareError", (error) =>
        Effect.succeed(new Response(error.message, { status: 422 })),
      ),
    ),
  );

const connectOf = Schema.decodeUnknownSync(Schema.fromJsonString(Vault.Connect));

const costOf = Schema.decodeUnknownSync(Schema.fromJsonString(Vault.ReadCost));

const adoptOf = Schema.decodeUnknownSync(Schema.fromJsonString(Vault.Adopt));

export class TokenVault extends DurableObject<Env> {
  private readonly vault = Vault.make(
    {
      get: (key) => this.ctx.storage.get<string>(key),
      put: (key, value) => this.ctx.storage.put(key, value),
      remove: async (key) => {
        await this.ctx.storage.delete(key);
      },
    },
    {
      key: this.env.VAULT_KEY,
      prefix: this.env.FARSTEP_NAME,
      stage: this.env.ALCHEMY_STAGE,
      account: {
        id: this.env.ALCHEMY_CLOUDFLARE_ACCOUNT_ID,
        name: this.env.FARSTEP_ACCOUNT_NAME || this.env.ALCHEMY_CLOUDFLARE_ACCOUNT_ID,
      },
      usageToken: this.env.FARSTEP_USAGE_TOKEN ?? "",
      deployToken: this.env.FARSTEP_DEPLOY_TOKEN ?? "",
    },
  );

  /** For the Worker below, which is the only one that can call it. */
  deployToken() {
    return Effect.runPromise(this.vault.deployToken);
  }

  override async fetch(request: Request) {
    const body = await request.text();

    switch (new URL(request.url).pathname) {
      case "/status":
        return reply(CloudflareStatus, this.vault.status);
      case "/connect":
        return reply(CloudflareConnected, this.vault.connect(connectOf(body)));
      case "/disconnect":
        return reply(CloudflareStatus, this.vault.disconnect);
      case "/cost":
        return reply(CloudflareCost, this.vault.cost(costOf(body).refresh));
      case "/cost/connect":
        return reply(CloudflareCost, this.vault.connectCost(connectOf(body)));
      case "/cost/disconnect":
        return reply(CloudflareCost, this.vault.disconnectCost);
      case "/adopt":
        return reply(Schema.Null, this.vault.adopt(adoptOf(body)).pipe(Effect.as(null)));
      default:
        return new Response("Not found\n", { status: 404 });
    }
  }
}

const denied = (reason: string) =>
  new Response(`farstep egress: ${reason}\n`, {
    status: 403,
    headers: { "x-farstep-denied": "1" },
  });

/** A deploy step's request, with the token in place of the placeholder. */
const forward = async (request: Request, env: Env, token: () => Promise<string | null>) => {
  const url = request.headers.get(Vault.FORWARD_URL) ?? "";
  const headers = new Headers(request.headers);

  headers.delete(Vault.FORWARD_URL);

  if (!URL.canParse(url) || !wantsToken(headers.get("authorization")))
    return denied("this request does not ask for the token");

  const body =
    request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();

  const plain = await token();

  if (plain === null) return denied("no Cloudflare account is connected");

  const authorization = `Bearer ${plain}`;

  const reason = await refusal(
    { method: request.method, url, headers, body },
    {
      prefix: env.FARSTEP_NAME,
      stage: env.ALCHEMY_STAGE,
      domains: [env.FARSTEP_DOMAIN, env.FARSTEP_API_DOMAIN].filter((domain) => domain !== ""),
    },
    async (address) => {
      const found = await fetch(address, { headers: { authorization } });

      if (found.status === 404) return null;

      // Not JSON, so the change is refused: what it would change is not known.
      return found.ok ? found.text() : "";
    },
  );

  if (reason !== null) return denied(reason);

  headers.set("authorization", authorization);

  // A redirect goes back to the step, so the token never follows one to another host.
  return fetch(url, { method: request.method, headers, body, redirect: "manual" });
};

export default {
  /** Reached only through the Api's binding: this Worker has no address. */
  async fetch(request: Request, env: Env) {
    const vault = env.VAULT.getByName("tokens");

    return new URL(request.url).pathname === "/forward"
      ? forward(request, env, () => vault.deployToken())
      : vault.fetch(request);
  },
};
