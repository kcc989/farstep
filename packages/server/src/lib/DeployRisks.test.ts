import { describe, expect, it } from "vitest";
import { judge, type Live, liveOf, plansOf, uploadOf } from "./DeployRisks.ts";
import { pass, type Send } from "./PreviewGate.ts";

const ACCOUNT = "a".repeat(32);

const live = (over: Partial<Live>): Live => ({
  worker: "shop",
  tag: "v1",
  tags: [],
  classes: ["Repo"],
  ...over,
});

const wrangler = (migrations: ReadonlyArray<object>, bound: ReadonlyArray<string>) =>
  plansOf(
    "apps/shop/wrangler.jsonc",
    `{
      // The shop.
      "name": "shop",
      "durable_objects": { "bindings": ${JSON.stringify(bound.map((name) => ({ name, class_name: name })))} },
      "migrations": ${JSON.stringify(migrations)},
    }`,
  );

const ofWrangler = (
  migrations: ReadonlyArray<object>,
  bound: ReadonlyArray<string>,
  now: Partial<Live> = {},
) => judge({ plans: wrangler(migrations, bound), uploads: [], missing: [], live: [live(now)] });

const first = { tag: "v1", new_sqlite_classes: ["Repo"] };

describe("Durable Objects of a change with Wrangler", () => {
  it("lets a change through that adds or renames a class in a new migration", () => {
    const added = { tag: "v2", new_sqlite_classes: ["Cart"] };
    const renamed = { tag: "v2", renamed_classes: [{ from: "Repo", to: "Store" }] };

    expect(ofWrangler([first], ["Repo"])?.success).toBe(true);
    expect(ofWrangler([first, added], ["Repo", "Cart"])?.success).toBe(true);
    expect(ofWrangler([first, renamed], ["Store"])?.success).toBe(true);
  });

  it("fails when a migration that ran in production was edited", () => {
    const edited = { tag: "v1", new_sqlite_classes: ["Store"] };

    expect(ofWrangler([edited], ["Store"])).toMatchObject({
      success: false,
      log: expect.stringContaining("uses the class Store"),
    });
    // Its tag too: Wrangler then runs all of them again.
    expect(ofWrangler([{ ...first, tag: "first" }], ["Repo"])).toMatchObject({
      success: false,
      log: expect.stringContaining("which is there already"),
    });
  });

  it("fails when data would be deleted, by the name that production has", () => {
    const renamed = { tag: "v2", renamed_classes: [{ from: "Repo", to: "Store" }] };
    const deleted = { tag: "v3", deleted_classes: ["Store"] };

    expect(ofWrangler([first, renamed, deleted], [])).toMatchObject({
      success: false,
      log: expect.stringContaining("deletes the Durable Object class Repo"),
    });
  });

  it("reads the environments of a TOML file, and says nothing of a Worker that is not live", () => {
    const plans = plansOf(
      "wrangler.toml",
      `name = "shop"
[[migrations]]
tag = "v1"
new_sqlite_classes = ["Repo"]
[[env.live.durable_objects.bindings]]
name = "CART"
class_name = "Cart"`,
    );

    const judged = (worker: string) =>
      judge({ plans, uploads: [], missing: [], live: [live({ worker })] });

    expect(judged("shop-live")?.success).toBe(false);
    expect(judged("another")).toBeNull();
  });
});

describe("Durable Objects of a change with Alchemy", () => {
  it("fails only when a class goes away, not when it gets another name", () => {
    const now = live({ tag: null, tags: ["alchemy:dos:Repo;Cart=CartObject"] });
    const classes = ["Repo", "CartObject"];

    const judged = (tag: string) => {
      const upload = uploadOf("shop", { tags: ["alchemy:id:Shop", tag] });

      return judge({
        plans: [],
        uploads: upload === null ? [] : [upload],
        missing: [],
        live: [{ ...now, classes }],
      });
    };

    expect(judged("alchemy:dos:Repo;Cart=Basket")?.success).toBe(true);
    expect(judged("alchemy:dos:Repo")).toMatchObject({
      success: false,
      log: expect.stringContaining("CartObject"),
    });
    expect(uploadOf("shop", { tags: [] })).toBeNull();
  });
});

const account =
  (objects: Response): Send =>
  async (path) =>
    path.endsWith("/workers/scripts")
      ? Response.json({ result: [{ id: "shop", migration_tag: "v1" }, { id: "other" }] })
      : objects;

const send: Send = async () =>
  Response.json(
    { success: false, errors: [{ code: 10_000, message: "Authentication error" }] },
    { status: 403 },
  );

describe("what Cloudflare says", () => {
  it("reads production, and compares nothing with a part of it", async () => {
    const objects = [
      { id: "1", script: "shop", class: "Repo" },
      { id: "2", script: "other", class: "Secret" },
    ];

    expect(await liveOf(ACCOUNT, ["shop"], account(Response.json({ result: objects })))).toEqual([
      live({}),
    ]);
    expect(
      await liveOf(ACCOUNT, ["shop"], account(new Response("no", { status: 500 }))),
    ).toBeNull();
  });

  it("finds a permission that production needs, and not one that only the preview needs", async () => {
    const missing = async (path: string, answer: Send = send) =>
      (
        await pass(
          {
            method: "GET",
            url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`,
            headers: new Headers(),
            body: null,
          },
          { prefix: "fsp-0123456789ab", accountId: ACCOUNT, keys: {} },
          answer,
        )
      ).missing;

    expect(await missing("/hyperdrive/configs/x")).toBe("Hyperdrive: Edit");
    expect(await missing("/queues/x")).toBe("Queues: Edit");
    expect(await missing("/hyperdrive/configs/x", async () => Response.json({}))).toBeNull();
    // Not a permission: the account does not have the product.
    expect(
      await missing(
        "/r2/buckets/x/objects",
        async () => new Response("Please enable R2 in the dashboard", { status: 403 }),
      ),
    ).toBeNull();

    const form = new FormData();

    form.set(
      "metadata",
      JSON.stringify({ bindings: [{ type: "kv_namespace", name: "A", namespace_id: "1" }] }),
    );

    const upload = new Request("https://x.example", { method: "POST", body: form });

    const { missing: ofUpload, refused } = await pass(
      {
        method: "PUT",
        url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/shop`,
        headers: upload.headers,
        body: await upload.arrayBuffer(),
      },
      { prefix: "fsp-0123456789ab", accountId: ACCOUNT, keys: {} },
      async (path, init) =>
        path.includes("/storage/") ? send(path, init) : Response.json({ result: [] }),
    );

    expect(refused).not.toBeNull();
    expect(ofUpload).toBeNull();
  });
});
