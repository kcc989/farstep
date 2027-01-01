import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as Secrets from "./DeploymentSecrets.ts";

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(RuntimeContext, {
        Type: "test",
        id: "test",
        env: {},
        get: () => Effect.succeed(undefined),
        set: (id: string) => Effect.succeed(id),
      }),
    ),
  );

const setup = () => {
  const stored = new Map<string, string>();

  const vault = Secrets.make(
    {
      put: (schema, key, value) =>
        Effect.sync(
          () => void stored.set(key, Schema.encodeSync(Schema.fromJsonString(schema))(value)),
        ),
      remove: (key) => Effect.sync(() => void stored.delete(key)),
      list: (schema, prefix) =>
        Effect.sync(() =>
          [...stored].flatMap(([key, raw]) =>
            key.startsWith(prefix)
              ? [[key, Schema.decodeUnknownSync(Schema.fromJsonString(schema))(raw)] as const]
              : [],
          ),
        ),
    },
    () => Redacted.make("ab".repeat(32)),
  );

  return { vault, stored };
};

const source = {
  projectId: "project",
  repository: "shop",
  store: "shop-store",
  accountId: "account",
  branch: "main",
};

const key = { repository: source.repository, worker: "shop-api", name: "MAIL_KEY" };
const address = `https://api.cloudflare.com/client/v4/accounts/account/workers/scripts/${key.worker}`;

it("only releases to the live production target, never a check, preview, fork or other branch", () => {
  const pipeline = { repository: source.repository, branch: source.branch };
  const live = { ...source, pipeline, defaultBranch: "main" };
  expect(Secrets.production(live)).toEqual(source);

  for (const change of [
    { fork: "copy" },
    { previewOf: "1" },
    { pipeline: { ...pipeline, preview: true } },
    { pipeline: { ...pipeline, branch: "topic" } },
    { accountId: null },
  ])
    expect(Secrets.production({ ...live, ...change })).toBeNull();
  const upload = new Request(address, { method: "PUT" });

  for (const job of [undefined, "check", "preview"])
    expect(Secrets.target(job, null, upload, source)).toBeNull();
  expect(Secrets.target("deploy", "fsp-123", upload, source)).toBeNull();
  expect(Secrets.target("deploy", null, upload, source)).toBe(key.worker);

  for (const other of [
    address.replace("/account/", "/other/"),
    address.replace("api.cloudflare.com", "example.com"),
    address + "/settings",
  ])
    expect(
      Secrets.target("deploy", null, new Request(other, { method: "PUT" }), source),
    ).toBeNull();
});

it("seals and rotates one exact binding, injects it only in upload metadata and stops after removal", async () => {
  const { vault, stored } = setup();
  const save = (value: string) => run(vault.save(source, key.worker, key.name, value));
  expect(await save(" ")).not.toBeNull();
  expect(await run(vault.save(source, "fsp-123-shop", key.name, "synthetic"))).not.toBeNull();
  expect(await save("synthetic-one")).toBeNull();
  expect(await run(vault.bindings(source, key.worker))).toEqual([
    { name: key.name, text: "synthetic-one" },
  ]);
  expect(await save("synthetic-two")).toBeNull();
  expect([...stored.values()].join()).not.toContain("synthetic");
  expect(await run(vault.list())).toEqual([key]);

  for (const field of Object.keys(source))
    expect(await run(vault.bindings({ ...source, [field]: "other" }, key.worker))).toEqual([]);
  expect(await run(vault.bindings(source, "shop-web"))).toEqual([]);
  const body = new FormData();
  const keep = { name: "OTHER", type: "plain_text", text: "ok" };
  body.set(
    "metadata",
    new Blob(
      [
        JSON.stringify({
          main_module: "a.js",
          bindings: [keep, { name: key.name, type: "plain_text", text: "placeholder" }],
        }),
      ],
      { type: "application/json" },
    ),
  );
  body.set("a.js", new Blob(["export default {}"]), "a.js");
  const asked = new Request(address + "/versions", { method: "POST", body });
  expect(Secrets.target("deploy", null, asked, source)).toBe(key.worker);

  const next = await Secrets.bind(
    asked,
    asked.headers,
    (await run(vault.bindings(source, key.worker))) ?? [],
  );

  const sent = await next?.formData();
  expect(await new Response(sent?.get("metadata")).text()).toBe(
    JSON.stringify({
      main_module: "a.js",
      bindings: [keep, { type: "secret_text", name: key.name, text: "synthetic-two" }],
    }),
  );
  expect(await new Response(sent?.get("a.js")).text()).toBe("export default {}");
  await run(vault.remove(key));
  expect(await run(vault.bindings(source, key.worker))).toEqual([]);
  expect(await run(vault.list())).toEqual([]);
});
