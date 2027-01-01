import {
  CloudflareConnected,
  CloudflareCost,
  CloudflareStatus,
} from "@farstep/contract/Cloudflare";
import { DeploymentUpdate } from "@farstep/contract/Update";
import { DurableObject } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { transform } from "sucrase";
import BUILDER from "../builder/worker.ts?raw";
import UPDATE from "../builder/update.sh?raw";
import { type CloudflareError, wantsToken } from "../lib/CloudflareAccount.ts";
import { AppError, ErrorQuery } from "../lib/AppErrors.ts";
import * as DeployRisks from "../lib/DeployRisks.ts";
import { AppUsage } from "../lib/AppUsage.ts";
import { LiveQuery } from "../lib/LiveSites.ts";
import * as PreviewGate from "../lib/PreviewGate.ts";
import type { Send } from "../lib/PreviewGate.ts";
import { resources, type Receipt } from "../lib/PreviewResources.ts";
import * as Updates from "../lib/Updates.ts";
import * as Vault from "../lib/Vault.ts";
import { type Asked, refusal } from "../lib/VaultGuard.ts";

/**
 * The Vault Worker: the only one with the Cloudflare tokens (lib/Vault.ts). It has no address,
 * and only the Api is bound to it. No answer has a token in it. A deploy step's request comes
 * through here to get its token, after a check of what it changes (lib/VaultGuard.ts).
 *
 * Plain async code, like the Ci Worker: the entry is a few lines around Effect programs.
 */

interface Env {
  readonly VAULT: DurableObjectNamespace<TokenVault>;
  readonly UPDATER: DurableObjectNamespace<Updater>;
  readonly VAULT_KEY: string;
  readonly FARSTEP_NAME: string;
  readonly FARSTEP_SETUP: string;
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

const errorsOf = Schema.decodeUnknownSync(Schema.fromJsonString(ErrorQuery));

const liveOf = Schema.decodeUnknownSync(Schema.fromJsonString(LiveQuery));

export class TokenVault extends DurableObject<Env> {
  // One separate object per preview generation, never the object called "tokens".
  getReceipt(path: string) {
    return this.ctx.storage.get<Receipt>(`made:${path}`);
  }

  remember(receipt: Receipt) {
    return this.ctx.storage.put(`made:${receipt.path}`, receipt);
  }

  async forget(path: string) {
    await this.ctx.storage.delete(`made:${path}`);
  }

  async receipts() {
    return [...(await this.ctx.storage.list<Receipt>({ prefix: "made:" })).values()];
  }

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
  deployAccess(): Promise<Access | null> {
    return Effect.runPromise(
      Effect.all([this.vault.deployToken, this.vault.status]).pipe(
        Effect.map(([token, { account }]) =>
          token === null || account === null ? null : { token, accountId: account.id },
        ),
      ),
    );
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
      case "/errors":
        return reply(Schema.Array(AppError), this.vault.errors(errorsOf(body)));
      case "/usage":
        return reply(Schema.Array(AppUsage), this.vault.usage(errorsOf(body)));
      case "/live":
        return reply(Schema.Array(Schema.String), this.vault.live(liveOf(body)));
      case "/adopt":
        return reply(Schema.Null, this.vault.adopt(adoptOf(body)).pipe(Effect.as(null)));
      default:
        return new Response("Not found\n", { status: 404 });
    }
  }
}

const UpdateText = Schema.fromJsonString(DeploymentUpdate);
const updateText = Schema.encodeSync(UpdateText);

/** An update of Farstep itself, which an admin starts in the app (lib/Updates.ts). */
export class Updater extends DurableObject<Env> {
  private readonly updates = Updates.make(
    {
      get: (key) => this.ctx.storage.get<string>(key),
      put: (key, value) => this.ctx.storage.put(key, value),
      remove: async (key) => {
        await this.ctx.storage.delete(key);
      },
      wake: (ms) => this.ctx.storage.setAlarm(Date.now() + ms),
    },
    {
      key: this.env.VAULT_KEY,
      prefix: this.env.FARSTEP_NAME,
      stage: this.env.ALCHEMY_STAGE,
      accountId: this.env.ALCHEMY_CLOUDFLARE_ACCOUNT_ID,
      installed: Updates.installedOf(this.env.FARSTEP_SETUP),
      script: UPDATE,
      worker: () => transform(BUILDER, { transforms: ["typescript"] }).code,
    },
  );

  override alarm() {
    return this.updates.tick();
  }

  override async fetch(request: Request) {
    switch (new URL(request.url).pathname) {
      case "/update":
        return new Response(updateText(await this.updates.view(false)));
      case "/update/look":
        return new Response(updateText(await this.updates.view(true)));
      case "/update/start":
        return new Response(updateText(await this.updates.start()));
      case "/update/keep":
        return new Response(updateText(await this.updates.keep(true)));
      case "/update/forget":
        return new Response(updateText(await this.updates.keep(false)));
      case "/update/cancel":
        return new Response(updateText(await this.updates.cancel()));
      default:
        return new Response("Not found\n", { status: 404 });
    }
  }
}

const askUpdater = async (request: Request, env: Env) => {
  const answer = await env.UPDATER.getByName("updater").fetch(request);

  if (!answer.ok) return answer;

  const update = Schema.decodeUnknownSync(UpdateText)(await answer.text());

  return new Response(
    updateText(Updates.asRunning(update, Updates.installedOf(env.FARSTEP_SETUP))),
  );
};

const denied = (reason: string) =>
  new Response(`farstep egress: ${reason}\n`, {
    status: 403,
    headers: { "x-farstep-denied": "1" },
  });

/** Sends a request with the token, when it leaves Farstep's own resources alone. */
const sender =
  (env: Env, token: string) =>
  async (asked: Asked): Promise<Response> => {
    const authorization = `Bearer ${token}`;

    const reason = await refusal(
      asked,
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

    const headers = new Headers(asked.headers);

    headers.set("authorization", authorization);

    // A redirect goes back to the step, so the token never follows one to another host.
    return fetch(asked.url, {
      method: asked.method,
      headers,
      body: asked.body,
      redirect: "manual",
    });
  };

/** How the preview's gate sends a request: through the same guard as a deploy's. */
const previewSend =
  (env: Env, token: string): Send =>
  async (path, init) => {
    const request = new Request(`https://api.cloudflare.com/client/v4${path}`, init);

    return sender(
      env,
      token,
    )({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.method === "GET" ? null : await request.arrayBuffer(),
    });
  };

const grantOf = Schema.decodeUnknownSync(Schema.fromJsonString(Vault.PreviewGrant));

const productionOf = Schema.decodeUnknownSync(Schema.fromJsonString(Vault.ReadProduction));

const removalOf = Schema.decodeUnknownSync(Schema.fromJsonString(Vault.RemovePreview));

interface Access {
  readonly token: string;
  readonly accountId: string;
}

const owned = (env: Env, access: Access, prefix: string, owner: Vault.PreviewOwner) =>
  access.accountId !== owner.accountId || !PreviewGate.isPrefix(prefix) || !owner.generation
    ? null
    : resources(
        access.accountId,
        prefix,
        env.VAULT.getByName(
          JSON.stringify(["preview", access.accountId, prefix, owner.generation]),
        ),
        previewSend(env, access.token),
      );

/** A preview step's request, as far as its gate lets it go. */
const forwardPreview = async (
  asked: Asked,
  grant: Vault.PreviewGrant,
  env: Env,
  access: Access,
) => {
  const journal = owned(env, access, grant.prefix, grant.owner);

  if (!journal) return denied("wrong preview account");

  const { response, uploaded, refused, missing } = await PreviewGate.pass(
    asked,
    { ...grant, accountId: access.accountId, mayBind: journal.mayBind },
    journal.guarded,
  );

  const answer = new Response(response.body, response);

  if (uploaded !== null) answer.headers.set(Vault.UPLOADED, Vault.uploadedText(uploaded));

  if (refused !== null) answer.headers.set(Vault.REFUSED, encodeURIComponent(refused));

  if (missing !== null) answer.headers.set(Vault.MISSING, encodeURIComponent(missing));

  return answer;
};

/** A deploy step's request, with the token in place of the placeholder. */
const forward = async (request: Request, env: Env, access: () => Promise<Access | null>) => {
  const url = request.headers.get(Vault.FORWARD_URL) ?? "";
  const headers = new Headers(request.headers);

  const grant = request.headers.get(Vault.FORWARD_PREVIEW);

  headers.delete(Vault.FORWARD_URL);
  headers.delete(Vault.FORWARD_PREVIEW);

  if (!URL.canParse(url) || !wantsToken(headers.get("authorization")))
    return denied("this request does not ask for the token");

  const body =
    request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();

  const found = await access();

  if (found === null) return denied("no Cloudflare account is connected");

  const asked = { method: request.method, url, headers, body };

  return grant === null
    ? sender(env, found.token)(asked)
    : forwardPreview(asked, grantOf(decodeURIComponent(grant)), env, found);
};

export default {
  /** Reached only through the Api's binding: this Worker has no address. */
  async fetch(request: Request, env: Env) {
    const vault = env.VAULT.getByName("tokens");

    const access = () => vault.deployAccess();

    switch (new URL(request.url).pathname) {
      case "/update":
      case "/update/look":
      case "/update/start":
      case "/update/keep":
      case "/update/forget":
      case "/update/cancel":
        return askUpdater(request, env);
      case "/forward":
        return forward(request, env, access);
      case "/preview/cleanup": {
        const { prefix, owner } = removalOf(await request.text());
        const found = await access();
        const journal = found === null ? null : owned(env, found, prefix, owner);

        return Response.json(journal !== null && (await journal.remove()));
      }

      case "/production": {
        const { workers } = productionOf(await request.text());
        const found = await access();

        return Response.json(
          found === null
            ? null
            : await DeployRisks.liveOf(found.accountId, workers, previewSend(env, found.token)),
        );
      }

      default:
        return vault.fetch(request);
    }
  },
};
