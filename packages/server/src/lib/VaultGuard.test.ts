import { describe, expect, it } from "vitest";
import { refusal } from "./VaultGuard.ts";

const OWN = { prefix: "farstep", stage: "prod", domains: ["farstep.example.com"] };
const ACCOUNT = "https://api.cloudflare.com/client/v4/accounts/abc";
const ZONE = "https://api.cloudflare.com/client/v4/zones/abc";
const API = "farstep-api-prod-x1y2";

const ask = (method: string, url: string, body: string | FormData | null = null, found = "{}") => {
  const request = new Request(url, { method, body });

  return request
    .arrayBuffer()
    .then((bytes) =>
      refusal(
        { method, url, headers: request.headers, body: body === null ? null : bytes },
        OWN,
        async () => found,
      ),
    );
};

const named = (name: string) => JSON.stringify({ result: { name } });

const upload = (metadata: string, code = "export default {}") => {
  const form = new FormData();

  form.set("metadata", new Blob([metadata], { type: "application/json" }), "metadata.json");
  form.set("index.js", new Blob([code], { type: "application/javascript+module" }), "index.js");

  return form;
};

describe("what a deploy step may ask Cloudflare for", () => {
  it.each([
    ["GET", `${ACCOUNT}/workers/scripts`],
    ["PUT", `${ACCOUNT}/workers/scripts/shop`],
    ["DELETE", `${ACCOUNT}/workers/scripts/farstep-site`],
    ["PUT", `${ACCOUNT}/workers/scripts/shop/subdomain`],
    ["GET", `${ACCOUNT}/workers/subdomain`],
    ["GET", "https://api.cloudflare.com/client/v4/user/tokens/verify"],
    // The name of a stored file can have slashes in it.
    ["PUT", `${ACCOUNT}/r2/buckets/shop-files/objects/a%2F%2Fb/tokens`],
  ])("lets %s %s through", async (method, url) => {
    expect(await ask(method, url)).toBeNull();
  });

  it.each([
    ["PUT", `${ACCOUNT}/workers/scripts/${API}`],
    ["GET", `${ACCOUNT}/workers/scripts/${API}/content`],
    ["PUT", `${ACCOUNT}/workers/scripts/farstep%2Dapi%2Dprod%2Dx1y2`],
    ["PUT", `${ACCOUNT}/workers/scripts/x/../${API}`],
    ["PUT", `${ACCOUNT}/workers/scripts/x%2F..%2F${API}`],
    ["PUT", `${ACCOUNT}/workers//subdomain`],
    ["PUT", `${ACCOUNT}/workers/%73ubdomain`],
    ["POST", `${ACCOUNT}/%74okens`],
    ["PATCH", `${ACCOUNT}/workers/services/${API}/environments/production/settings`],
    ["GET", `${ACCOUNT}/r2/buckets/farstep-projectfiles-prod-x1/objects/a`],
    ["PUT", `${ACCOUNT}/workers/scripts/alchemy-state-store`],
    // The temporary Worker of an update, which holds the access (Updates.ts).
    ["PUT", `${ACCOUNT}/workers/scripts/farstep-updater-prod-temp`],
    ["PUT", `${ACCOUNT}/workers/subdomain`],
    ["POST", `${ACCOUNT}/tokens`],
    ["POST", `${ACCOUNT}/workers/observability/telemetry/query`],
    ["GET", "https://api.cloudflare.com.evil.example/client/v4/accounts"],
    ["GET", "http://api.cloudflare.com/client/v4/accounts"],
  ])("refuses %s %s", async (method, url) => {
    expect(await ask(method, url)).not.toBeNull();
  });

  it("lets a project upload its own Worker, also one that links to Farstep", async () => {
    const metadata = JSON.stringify({
      main_module: "index.js",
      bindings: [
        { type: "r2_bucket", name: "FILES", bucket_name: "shop-files" },
        { type: "plain_text", name: "APP", text: "https://farstep.example.com" },
        // As in the state store that Alchemy makes for a project.
        { type: "secrets_store_secret", name: "AlchemyStateStoreToken", secret_name: "shop_token" },
      ],
    });

    expect(
      await ask("PUT", `${ACCOUNT}/workers/scripts/shop`, upload(metadata, `const x = "${API}"`)),
    ).toBeNull();
  });

  it.each([
    JSON.stringify({ bindings: [{ type: "service", name: "A", service: API }] }),
    JSON.stringify({
      bindings: [{ type: "durable_object_namespace", class_name: "Owner", script_name: API }],
    }),
    JSON.stringify({ migrations: { transferred_classes: [{ from_script: API, from: "Owner" }] } }),
    `{"bindings":[{"type":"service","service":"\\u0066arstep-api-prod-x1y2"}]}`,
    `{"bindings":[{"type":"service","service":"${API}","service":"shop"}]}`,
    `{"bindings":[{"type":"kv_namespace","type":"durable_object_namespace","namespace_id":"1"}]}`,
    JSON.stringify({ bindings: [{ type: "artifacts", name: "A", namespace: "farstep-code" }] }),
    JSON.stringify({
      bindings: [{ type: "secrets_store_secret", secret_name: "AlchemyStateStoreToken" }],
    }),
    // A variable may have that name, but this must not hide which secret it reads.
    `{"bindings":[{"type":"secrets_store_secret","name":"\\u0041lchemyStateStoreToken","secret_name":"\\u0041lchemyStateStoreToken"}]}`,
    "not json",
  ])("refuses an upload with the settings %s", async (metadata) => {
    expect(await ask("PUT", `${ACCOUNT}/workers/scripts/shop`, upload(metadata))).not.toBeNull();
  });

  it("lets a deploy bind the storage of the project's own Durable Objects only", async () => {
    const all = JSON.stringify({
      result: [
        { id: "ours", script: API },
        { id: "theirs", script: "shop" },
      ],
    });

    const bind = (id: string, found = all) =>
      ask(
        "PUT",
        `${ACCOUNT}/workers/scripts/shop`,
        upload(
          JSON.stringify({ bindings: [{ type: "durable_object_namespace", namespace_id: id }] }),
        ),
        found,
      );

    const pages = (id: string) =>
      ask(
        "PATCH",
        `${ACCOUNT}/pages/projects/shop`,
        JSON.stringify({
          deployment_configs: {
            production: {
              durable_object_namespaces: { A: { namespace_id: id } },
              kv_namespaces: { B: { namespace_id: "a-store" } },
            },
          },
        }),
        all,
      );

    expect(await bind("theirs")).toBeNull();
    expect(await bind("ours")).not.toBeNull();
    expect(await bind("unknown")).not.toBeNull();
    expect(await bind("theirs", "no answer")).not.toBeNull();
    expect(await pages("theirs")).toBeNull();
    expect(await pages("ours")).not.toBeNull();
  });

  it("keeps routes and domains off Farstep's own address", async () => {
    const route = (pattern: string) =>
      ask("POST", `${ZONE}/workers/routes`, JSON.stringify({ pattern, script: "shop" }));

    expect(await route("shop.example.com/*")).toBeNull();
    expect(await route("farstep.example.com/api/*")).not.toBeNull();
    expect(await route("*.example.com/*")).not.toBeNull();
    expect(await route("*example.com/*")).not.toBeNull();

    expect(
      await ask(
        "PUT",
        `${ACCOUNT}/workers/domains`,
        JSON.stringify({ hostname: "farstep.example.com", service: "shop" }),
      ),
    ).not.toBeNull();
  });

  it("lets a deploy change one secret of the project, never the store with Farstep's own", async () => {
    const store = `${ACCOUNT}/secrets_store/stores/s1`;
    const add = (name: string) => ask("POST", `${store}/secrets`, JSON.stringify([{ name }]));

    expect(await add("shop_token")).toBeNull();
    expect(await add("AlchemyStateStoreToken")).not.toBeNull();
    expect(await ask("DELETE", `${store}/secrets/1`, null, named("shop_token"))).toBeNull();
    expect(
      await ask("DELETE", `${store}/secrets/1`, null, named("AlchemyStateStoreToken")),
    ).not.toBeNull();
    expect(await ask("DELETE", `${store}/secrets`, JSON.stringify([{ id: "1" }]))).not.toBeNull();
    expect(await ask("DELETE", store)).not.toBeNull();
  });

  it("asks Cloudflare for the name behind an id before a change", async () => {
    expect(await ask("PATCH", `${ACCOUNT}/workers/workers/123`, "{}", named("shop"))).toBeNull();

    expect(
      await ask("DELETE", `${ACCOUNT}/workers/workers/123/versions/1`, null, named(API)),
    ).not.toBeNull();

    expect(
      await ask(
        "DELETE",
        `${ACCOUNT}/workers/domains/123`,
        null,
        JSON.stringify({ result: { hostname: "farstep.example.com" } }),
      ),
    ).not.toBeNull();
  });
});
