/**
 * The Worker that holds the Cloudflare token for tests (docs/test-deployments.md):
 *
 *   POST /start          a job on GitHub gets a stage of its own, and a key for it
 *   POST /images         whether the registry has the images of a deployment
 *   /client/v4/...       a request to Cloudflare, sent on when the rules allow it (rules.ts)
 *
 * No answer has the token in it.
 */
import * as Schema from "effect/Schema";
import { REGISTRY, published } from "../cloud-build/registry.ts";
import { isTestStage, newStage } from "../test-stage.ts";
import { jobRefusal, signStage, stageOf } from "./keys.ts";
import { KEY_HEADER, Looked, Start, Started, Wanted } from "./protocol.ts";
import { Refused, type Send, pass } from "./rules.ts";
import { deleteSnapshots } from "./snapshots.ts";

interface Env {
  /** stack.ts makes it. */
  readonly GUARD_KEY: string;
  /** deploy.ts puts it here through Cloudflare's API, so Alchemy keeps no copy. */
  readonly CLOUDFLARE_API_TOKEN?: string;
  readonly REPOSITORY_ID: string;
  readonly FARSTEP_PREFIX: string;
  readonly ALCHEMY_CLOUDFLARE_ACCOUNT_ID: string;
}

const API = "https://api.cloudflare.com/client/v4";

/** The shape of Cloudflare's own errors, so that Alchemy shows the reason. */
const refusal = (message: string, status = 403) =>
  Response.json(
    {
      success: false,
      errors: [{ code: 1, message: `Test guard: ${message}` }],
      messages: [],
      result: null,
    },
    { status },
  );

const senderOf =
  (token: string, request: Request): Send =>
  (path, { method, auth, headers, body }) =>
    fetch(`${API}${path}`, {
      method,
      headers: {
        ...headers,
        authorization:
          auth === "token" ? `Bearer ${token}` : (request.headers.get("authorization") ?? ""),
      },
      body: body ?? null,
      redirect: "manual",
    });

const start = async (request: Request, env: Env) => {
  const { hours, job } = Schema.decodeUnknownSync(Start)(await request.json());
  const why = await jobRefusal(job, env.REPOSITORY_ID);

  if (why !== null) return refusal(why);

  const stage = newStage(hours);

  return Response.json(
    Started.make({
      stage,
      key: await signStage(env.GUARD_KEY, stage),
      accountId: env.ALCHEMY_CLOUDFLARE_ACCOUNT_ID,
      prefix: env.FARSTEP_PREFIX,
    }),
  );
};

const Credentials = Schema.Struct({
  result: Schema.Struct({ username: Schema.optional(Schema.String), password: Schema.String }),
});

/** The sign-in to the registry reads every image of the account, so it stays here. */
const images = async (request: Request, env: Env, send: Send) => {
  const wanted = Schema.decodeUnknownSync(Wanted)(await request.json());
  const account = env.ALCHEMY_CLOUDFLARE_ACCOUNT_ID;

  const answer = await send(`/accounts/${account}/containers/registries/${REGISTRY}/credentials`, {
    method: "POST",
    auth: "token",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expiration_minutes: 5, permissions: ["pull"] }),
  });

  const { result } = Schema.decodeUnknownSync(Credentials)(await answer.json());
  const auth = btoa(`${result.username ?? "v1"}:${result.password}`);

  const [workspace, sandbox] = await Promise.all([
    published(auth, `${account}/${env.FARSTEP_PREFIX}-workspace`, wanted.workspace),
    published(auth, `${account}/${env.FARSTEP_PREFIX}-sandbox`, wanted.sandbox),
  ]);

  return Response.json(Looked.make({ workspace: workspace ?? null, sandbox: sandbox ?? null }));
};

const APPLICATION = /\/containers\/applications\/([0-9a-f-]{32,36})$/;

const answer = async (request: Request, env: Env): Promise<Response> => {
  const { pathname } = new URL(request.url);
  const token = env.CLOUDFLARE_API_TOKEN ?? "";

  if (token === "") return refusal("it has no Cloudflare token yet", 503);

  if (request.method === "POST" && pathname === "/start") return start(request, env);

  const stage = await stageOf(env.GUARD_KEY, request.headers.get(KEY_HEADER) ?? "");

  if (stage === null || !isTestStage(stage)) return refusal("the key is not good", 401);

  const send = senderOf(token, request);

  if (request.method === "POST" && pathname === "/images") return images(request, env, send);

  const accountId = env.ALCHEMY_CLOUDFLARE_ACCOUNT_ID;

  // `pass` reads whose application it is before it sends the removal.
  const sendAndClean: Send = async (path, init) => {
    const id = init.method === "DELETE" ? APPLICATION.exec(path)?.[1] : undefined;

    // A snapshot that stays costs a little. A container that stays costs more.
    if (id !== undefined) await deleteSnapshots(token, accountId, id).catch(console.error);

    return send(path, init);
  };

  return pass({ prefix: env.FARSTEP_PREFIX, stage, accountId }, request, sendAndClean);
};

export default {
  async fetch(request: Request, env: Env) {
    try {
      return await answer(request, env);
    } catch (error) {
      if (error instanceof Refused) return refusal(error.message);

      // The words of another error can have a part of a request in them.
      console.error(error);

      return refusal("the request failed", 502);
    }
  },
};
