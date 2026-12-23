import { describe, expect, it } from "vitest";
import * as Schema from "effect/Schema";
import { jobRefusal, signStage, stageOf } from "./keys.ts";
import { Refused, type Send, pass } from "./rules.ts";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TEST = { prefix: "farstep", stage: "test-hub7y-0a7a", accountId: ACCOUNT };
const API = "farstep-api-test-hub7y-0a7a-x1y2";
const CI = "farstep-ci-test-hub7y-0a7a-x1y2";
const BUCKET = "farstep-snapshots-test-hub7y-0a7a-x1y2";
const PROD = "farstep-api-prod-x1y2";
const OTHER = "farstep-api-test-hub7y-0a7b-x1y2";

type Settings = Readonly<Record<string, Schema.Json | undefined>>;

const ID = "aaaaaaaa-0000-4000-8000-000000000000";
const NAMESPACE = "0736189cdb6e4267ad76c37d30b1d21c";

const image = (name: string) =>
  `registry.cloudflare.com/${ACCOUNT}/${name}@sha256:${"a".repeat(64)}`;

/** Sends a request through the rules. Null: refused. */
const ask = async (method: string, path: string, body: BodyInit | null = null, answer = "{}") => {
  const sent: Array<{ path: string; method: string; auth: string; body: unknown }> = [];

  const send: Send = async (to, init) => {
    sent.push({ path: to, method: init.method, auth: init.auth, body: init.body ?? null });

    return new Response(answer, { headers: { "content-type": "application/json" } });
  };

  const url = `https://guard.example/client/v4/accounts/${ACCOUNT}/${path}`;

  try {
    const response = await pass(TEST, new Request(url, { method, body }), send);

    return { sent, text: await response.text() };
  } catch (error) {
    if (error instanceof Refused) return null;

    throw error;
  }
};

const upload = (settings: Settings, more: Readonly<Record<string, string>> = {}) => {
  const form = new FormData();

  form.append("metadata", new Blob([JSON.stringify({ main_module: "worker.js", ...settings })]));
  form.append("worker.js", new File(["export default {}"], "worker.js"));

  for (const [name, value] of Object.entries(more)) form.append(name, value);

  return form;
};

const bind = (binding: Settings) => upload({ bindings: [{ name: "X", ...binding }] });

const application = (more: Settings = {}) =>
  JSON.stringify({
    name: "farstep-cisandbox-test-hub7y-0a7a-x1y2",
    scheduling_policy: "default",
    constraints: {},
    instances: 0,
    max_instances: 20,
    durable_objects: { namespace_id: NAMESPACE },
    configuration: { image: image("farstep-sandbox"), instance_type: "standard-1" },
    ...more,
  });

const namespaceOf = (script: string) =>
  JSON.stringify({ success: true, result: [{ id: NAMESPACE, script }] });

const put = (form: FormData) => ask("PUT", `workers/scripts/${API}`, form);

const post = (body: string, script = CI) =>
  ask("POST", "containers/applications", body, namespaceOf(script));

const named = (name: string) => JSON.stringify({ success: true, result: { name } });

describe("what a test deployment may ask Cloudflare for", () => {
  it.each([
    ["GET", `workers/scripts/${API}/settings`],
    ["DELETE", `workers/scripts/${API}?force=true`],
    ["GET", "workers/subdomain"],
    ["GET", `workers/domains?service=${API}`],
    ["GET", `r2/buckets/${BUCKET}/domains/custom`],
    ["DELETE", `r2/buckets/${BUCKET}/objects/a%2Fb.txt`],
    ["GET", `workflows/${CI}-pipelinewor-73c2c21d`],
    ["DELETE", "artifacts/namespaces/farstep-code-test-hub7y-0a7a/repos/shop"],
    ["DELETE", "ai-gateway/gateways/farstep-systemone-test-hub7y-0a7a-x1y2"],
  ])("sends on: %s %s", async (method, path) => {
    const done = await ask(method, path);

    expect(done?.sent).toEqual([
      { method, path: `/accounts/${ACCOUNT}/${path}`, auth: "token", body: null },
    ]);
  });

  it.each([
    ["GET", `workers/scripts/${PROD}/settings`],
    ["DELETE", `workers/scripts/${OTHER}`],
    ["DELETE", `workers/scripts/x%2F..%2F${API}`],
    ["GET", `workers/scripts/${API}/%2e%2e/${PROD}/settings`],
    ["GET", "workers/scripts/shop/settings"],
    ["PUT", `workers/scripts/${API}/schedules`],
    ["GET", `workers/domains?service=${API}&service=${PROD}`],
    ["GET", "workers/domains"],
    ["GET", "r2/buckets/farstep-snapshots-prod-x1y2/objects"],
    ["DELETE", "artifacts/namespaces/farstep-code/repos/shop"],
    ["GET", "tokens"],
    ["POST", "tokens"],
    ["GET", "storage/kv/namespaces"],
    ["POST", `containers/registries/registry.cloudflare.com/credentials`],
    ["POST", "workers/observability/telemetry/query"],
    ["PUT", "workers/subdomain"],
    ["GET", "../../user/tokens"],
    ["GET", "workers/scripts/alchemy-state-store/settings"],
  ])("refuses: %s %s", async (method, path) => {
    expect(await ask(method, path, method === "GET" ? null : "{}")).toBeNull();
  });

  it("shows only the test's own things in a list", async () => {
    const workers = JSON.stringify({
      success: true,
      result: [{ id: API }, { id: PROD }, { id: "shop" }],
    });

    const buckets = JSON.stringify({
      success: true,
      result: { buckets: [{ name: BUCKET }, { name: "other" }] },
    });

    expect((await ask("GET", "workers/scripts", null, workers))?.text).toBe(
      JSON.stringify({ success: true, result: [{ id: API }] }),
    );
    expect((await ask("GET", "r2/buckets", null, buckets))?.text).toBe(
      JSON.stringify({ success: true, result: { buckets: [{ name: BUCKET }] } }),
    );
  });

  it("lets the upload of the site's files keep its own sign-in", async () => {
    expect((await ask("POST", "workers/assets/upload?base64=true", "x"))?.sent[0]?.auth).toBe(
      "caller",
    );
  });
});

describe("the upload of a Worker", () => {
  it("may bind what belongs to the test", async () => {
    const done = await put(
      upload({
        bindings: [
          { type: "service", name: "CI", service: CI },
          { type: "r2_bucket", name: "B", bucket_name: BUCKET },
          { type: "artifacts", name: "C", namespace: "farstep-code-test-hub7y-0a7a" },
          { type: "durable_object_namespace", name: "D", class_name: "D", script_name: CI },
          { type: "secret_text", name: "S", text: "secret" },
          { type: "ai", name: "AI" },
        ],
        containers: [
          {
            class_name: "Thread",
            name: "farstep-thread-containers-test-hub7y-0a7a-x1y2",
            images: { Workspace: image("farstep-workspace") },
          },
        ],
        exports: { Thread: { type: "durable-object", storage: "sqlite" } },
      }),
    );

    expect(done?.sent[0]?.body).toBeInstanceOf(FormData);
  });

  it.each([
    ["a Worker of production", bind({ type: "service", service: PROD })],
    ["a bucket of production", bind({ type: "r2_bucket", bucket_name: "farstep-files-prod-x1" })],
    ["the code of production", bind({ type: "artifacts", namespace: "farstep-code" })],
    [
      "the storage of another Worker",
      bind({ type: "durable_object_namespace", class_name: "Owner", script_name: PROD }),
    ],
    [
      "a storage by its id",
      bind({ type: "durable_object_namespace", class_name: "Owner", namespace_id: NAMESPACE }),
    ],
    [
      "the account's secrets",
      bind({ type: "secrets_store_secret", store_id: "a", secret_name: "b" }),
    ],
    ["a database", bind({ type: "d1", id: "abc" })],
    ["another image", upload({ containers: [{ class_name: "A", images: { A: image("shop") } }] })],
    ["the data of another Worker", upload({ migrations: { transferred_classes: [] } })],
    ["another tail", upload({ tail_consumers: [{ service: PROD }] })],
    ["settings two times", upload({}, { metadata: "{}" })],
    ["settings in capitals", upload({}, { Metadata: "{}" })],
  ])("is refused with %s", async (_, form) => {
    expect(await put(form)).toBeNull();
  });
});

describe("a container application", () => {
  it("may serve the test's own Worker", async () => {
    expect(await post(application())).not.toBeNull();
    expect(
      await post(application({ scheduling_policy: "durable_object", configuration: {} })),
    ).not.toBeNull();
  });

  it("is refused with something of another", async () => {
    expect(await post(application(), PROD)).toBeNull();
    expect(await post(application({ configuration: { image: image("shop") } }))).toBeNull();
    expect(await post(application({ configuration: {} }))).toBeNull();
    expect(await post(application({ name: "farstep-cisandbox-prod-x1y2" }))).toBeNull();
  });

  it("is removed only when its name is the test's", async () => {
    const path = `containers/applications/${ID}`;

    expect(
      await ask("DELETE", path, null, named("farstep-a-containers-test-hub7y-0a7a-x")),
    ).not.toBeNull();
    expect(await ask("DELETE", path, null, named("farstep-a-containers-prod-x"))).toBeNull();
  });
});

describe("the key of a test deployment", () => {
  it("is good for its stage and its time", async () => {
    const key = await signStage("secret", TEST.stage, 0);
    const [body = "", signature = ""] = key.split(".");
    const other = await signStage("secret", OTHER, 0);

    expect(await stageOf("secret", key, 1000)).toBe(TEST.stage);
    expect(await stageOf("secret", key, 7_200_000)).toBeNull();
    expect(await stageOf("other", key, 1000)).toBeNull();
    expect(await stageOf("secret", `${body}.${other.split(".")[1]}`, 1000)).toBeNull();
    expect(await stageOf("secret", `.${signature}`, 1000)).toBeNull();
    expect(await stageOf("secret", "", 1000)).toBeNull();
  });

  it("goes only to a job of this repository, in one of its environments", async () => {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

    const pair = await crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    );

    const { n, e } = await crypto.subtle.exportKey("jwk", pair.publicKey);

    const keys = async () => JSON.stringify({ keys: [{ kid: "k", n, e }] });

    const job = async (more: Settings = {}) => {
      const claims = {
        iss: "https://token.actions.githubusercontent.com",
        aud: "farstep-test-guard",
        exp: 1000,
        repository_id: "42",
        environment: "test",
        ...more,
      };

      const text = [{ alg: "RS256", kid: "k" }, claims]
        .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
        .join(".");

      const signature = await crypto.subtle.sign(algorithm, pair.privateKey, Buffer.from(text));

      return `${text}.${Buffer.from(signature).toString("base64url")}`;
    };

    const why = async (token: string) => jobRefusal(token, "42", 500_000, keys);
    const [head, , signature] = (await job()).split(".");
    const [, forged] = (await job({ repository_id: "42", environment: "production" })).split(".");

    expect(await why(await job())).toBeNull();

    for (const bad of [
      await job({ repository_id: "43" }),
      await job({ environment: "mac" }),
      await job({ environment: undefined }),
      await job({ aud: "npm" }),
      await job({ iss: "https://example.com" }),
      await job({ exp: 400 }),
      `${head}.${forged}.${signature}`,
      "",
    ])
      expect(await why(bad)).not.toBeNull();
  });
});
