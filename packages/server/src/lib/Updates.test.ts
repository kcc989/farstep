import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Updates from "./Updates.ts";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const entry = (version: string, title: string, at: string) =>
  `<entry><id>tag:github.com,2008:Grit::Commit/${version}</id><title>cut</title><updated>${at}</updated>
   <content type="html">
     &lt;pre style=&#39;white-space:pre-wrap;width:81ex&#39;&gt;${title}

more&lt;/pre&gt;</content></entry>`;

const FEED = `<feed>${entry(NEW, "Say &amp;quot;done&amp;quot; (#12)", "2026-12-24T01:00:00Z")}${entry(OLD, "First", "2026-12-23T01:00:00Z")}</feed>`;

/** A file in a tar archive, as GitHub makes them. */
const file = (path: string, text: string, folders = "") => {
  const header = new Uint8Array(512);
  const body = new TextEncoder().encode(text);
  const blocks = new Uint8Array(512 + Math.ceil(body.length / 512) * 512);

  header.set(new TextEncoder().encode(path));
  header.set(new TextEncoder().encode(body.length.toString(8).padStart(11, "0")), 124);
  header.set(new TextEncoder().encode(folders), 345);
  header[156] = path === "pax_global_header" ? 103 : 48;
  blocks.set(header);
  blocks.set(body, 512);

  return blocks;
};

const archive = (entries: Readonly<Record<string, string>>) =>
  new Response(
    new Blob([
      file("pax_global_header", "52 comment=\n"),
      file("references/long.md", "A long path", "farstep-1/.agents/skills"),
      file("farstep-1/bun.lock", "lock"),
      ...Object.entries(entries).map(([name, text]) => file(`farstep-1/changelog/${name}`, text)),
      file("farstep-1/docs/a.md", "New: Not an entry"),
    ])
      .stream()
      .pipeThrough(new CompressionStream("gzip")),
  );

const HAD = { "2026-12-23-first.md": "New: First\n" };

const installed = {
  repository: "someone/farstep",
  branch: "main",
  version: OLD,
  at: Date.parse("2026-12-23T01:00:00Z"),
  settings: { FARSTEP_NAME: "Farstep", FARSTEP_COST: "on", FARSTEP_DEPLOYS: "off" },
};

/** A Cloudflare and a GitHub that say yes, unless a test changes one of these. */
const world = {
  archive: (version: string): Response =>
    archive(
      version === OLD
        ? HAD
        : {
            ...HAD,
            "2026-12-24-menus.md": "Better: Menus look the same\n\nOn a phone\ntoo.\n",
            "README.md": "# Changelog",
          },
    ),
  token: (_asked: URLSearchParams): Response => Response.json({ access_token: "secret-access" }),
  account: () => Response.json({ success: true, result: [] }),
  status: () => Response.json({ started: true, exitCode: 0, steps: ["Finishing"], tail: "" }),
};

let calls: Array<string> = [];
let sent: Array<string> = [];

const answer = (method: string, url: URL, body: string) => {
  if (url.hostname === "github.com") return new Response(FEED);

  if (url.hostname === "codeload.github.com")
    return world.archive(url.pathname.split("/").at(-1) ?? "");

  if (url.hostname === "raw.githubusercontent.com")
    return Response.json({ base: ["workers:write"], cost: ["cost:read"], deploys: ["d1:write"] });

  if (url.pathname === "/oauth2/device/auth")
    return Response.json({
      device_code: "device",
      user_code: "CODE",
      verification_uri_complete: "https://dash.cloudflare.com/oauth2/device/verify?user_code=CODE",
      expires_in: 300,
      interval: 5,
    });

  if (url.pathname === "/oauth2/token") return world.token(new URLSearchParams(body));

  if (url.pathname === "/oauth2/revoke") return new Response("");

  if (url.hostname.endsWith("workers.dev"))
    return url.pathname === "/status" ? world.status() : Response.json({});

  if (method === "GET" && url.pathname.endsWith("/workers/scripts")) return world.account();

  if (url.pathname.endsWith("/settings"))
    return Response.json({
      success: true,
      result: { bindings: [{ name: "BUILDER", namespace_id: "ns" }] },
    });

  if (url.pathname.endsWith("/containers/applications") && method === "GET")
    return Response.json({
      success: true,
      result: [
        { id: "ours", durable_objects: { namespace_id: "ns" } },
        { id: "another", durable_objects: { namespace_id: "other" } },
      ],
    });

  return Response.json({ success: true, result: { subdomain: "sub" } });
};

const stored = new Map<string, string>();
let alarm: number | null = null;

/** A new object each time, as after a deploy that replaced the code. */
const updates = () =>
  Updates.make(
    {
      get: async (key) => stored.get(key),
      put: async (key, value) => void stored.set(key, value),
      remove: async (key) => void stored.delete(key),
      wake: async (ms) => void (alarm = ms),
    },
    {
      key: "key",
      prefix: "farstep",
      stage: "prod",
      accountId: "acc",
      installed,
      script: "echo",
      worker: () => "export default {}",
    },
  );

/** Plays the alarms until nothing waits. */
const toTheEnd = async () => {
  for (let count = 0; alarm !== null; count += 1) {
    if (count > 300) throw new Error("It does not end.");

    vi.setSystemTime(Date.now() + alarm);
    alarm = null;
    await updates().tick();
  }

  return (await updates().view(false)).run;
};

const kept = { ...world };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-24T02:00:00Z") });
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);

    calls.push(`${init?.method ?? "GET"} ${url.hostname}${url.pathname}`);
    sent.push(String(init?.body ?? ""));

    return answer(init?.method ?? "GET", url, String(init?.body ?? ""));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  stored.clear();
  calls = [];
  sent = [];
  alarm = null;
  Object.assign(world, kept);
});

const revoked = () => calls.some((call) => call.endsWith("/oauth2/revoke"));
const removed = () => calls.filter((call) => call.startsWith("DELETE"));

it("shows the entries of the changelog that the running version does not have", async () => {
  const { changes, recent, version } = await updates().view(false);

  expect(version).toBe(OLD);
  expect(changes).toEqual([
    {
      title: "Menus look the same",
      text: "On a phone too.",
      kind: "better",
      at: Date.parse("2026-12-24"),
    },
  ]);
  expect(recent?.map(({ title }) => title)).toEqual(["First"]);

  // Each version is read one time.
  await updates().view(false);
  expect(calls.filter((call) => call.includes("codeload"))).toHaveLength(2);

  // A feed that was kept from before the last update.
  expect(
    Updates.newerThan({ version: "c".repeat(40), at: Date.now() }, Updates.commitsIn(FEED)).changes,
  ).toEqual([]);
});

it("does not offer a version in which nobody notices a difference", async () => {
  world.archive = () => archive(HAD);

  expect((await updates().view(false)).changes).toEqual([]);
});

it("shows the commits when there is no changelog", async () => {
  world.archive = () => new Response("", { status: 500 });

  expect((await updates().view(false)).changes.map(({ title }) => title)).toEqual([`Say "done"`]);
});

it("does not offer the update that just went in", async () => {
  // The object still has the settings of the old version. The Worker has those of the new one.
  const old = await updates().view(false);

  expect(old.changes).toHaveLength(1);
  expect(Updates.asRunning(old, { version: NEW })).toMatchObject({ version: NEW, changes: [] });
  expect(Updates.asRunning(old, installed)).toBe(old);
});

it("updates after the approval, and hands the access back", async () => {
  const { run } = await updates().start();

  expect(run).toMatchObject({ state: "approve", code: "CODE" });
  expect(sent.find((body) => body.includes("scope="))).toMatch(
    /scope=workers%3Awrite\+cost%3Aread$/,
  );

  expect(await toTheEnd()).toMatchObject({ state: "done", version: NEW, problem: null });
  expect(revoked()).toBe(true);
  // Its own container and Worker, and nothing else of the account.
  expect(new Set(removed())).toEqual(
    new Set([
      "DELETE api.cloudflare.com/client/v4/accounts/acc/containers/applications/ours",
      "DELETE api.cloudflare.com/client/v4/accounts/acc/workers/scripts/farstep-updater-prod-temp",
    ]),
  );
  expect([...stored.values()].join("")).not.toContain("secret-access");

  // The next one can come minutes later. The sidebar does not ask for it at once.
  expect((await updates().view(false)).calm).toBe(true);
  vi.setSystemTime(Date.now() + 4 * 60 * 60_000);
  expect((await updates().view(false)).calm).toBe(false);
});

it("changes nothing without the approval", async () => {
  world.token = () => Response.json({ error: "access_denied" }, { status: 400 });
  await updates().start();

  expect(await toTheEnd()).toMatchObject({ state: "failed", steps: [] });
  expect(calls.some((call) => call.includes("api.cloudflare.com"))).toBe(false);
});

it("stops for a sign-in to another account", async () => {
  world.account = () => Response.json({ success: false }, { status: 403 });
  await updates().start();

  expect((await toTheEnd())?.problem).toContain("pick that account");
  expect(revoked()).toBe(true);
  expect(calls.some((call) => call.startsWith("PUT"))).toBe(false);
});

/** A container that ended with an error after these steps. */
const stops = (steps: ReadonlyArray<string>) => () =>
  Response.json({ started: true, exitCode: 1, steps, tail: "no: secret-access" });

it("says whether an update that failed changed something, and cleans up", async () => {
  world.status = stops(["Installing the packages"]);
  await updates().start();

  const early = await toTheEnd();

  expect(early).toMatchObject({ state: "failed", detail: "no: (access)" });
  expect(early?.problem).toContain("Nothing was changed");
  expect(removed().length).toBeGreaterThan(0);
  expect(revoked()).toBe(true);

  world.status = stops(["Installing the packages", Updates.DEPLOY_STEP]);
  await updates().start();
  expect((await toTheEnd())?.problem).toContain("some parts can be new");
});

/** Gives a new sign-in each time, and takes only the last one, as Cloudflare does. */
const renews = () => {
  let count = 0;

  return (asked: URLSearchParams) => {
    const last = asked.get("refresh_token");

    if (last !== null && last !== `stays-${count}`)
      return Response.json({ error: "invalid_grant" }, { status: 400 });

    count += 1;

    return Response.json({ access_token: "secret-access", refresh_token: `stays-${count}` });
  };
};

it("asks for the approval one time when the sign-in stays", async () => {
  world.token = renews();
  expect((await updates().view(false)).signIn).toBe("each");
  expect((await updates().keep(true)).signIn).toBe("next");

  expect((await updates().start()).run?.state).toBe("approve");
  expect(sent.some((body) => body.includes("offline_access"))).toBe(true);
  expect(await toTheEnd()).toMatchObject({ state: "done" });
  expect((await updates().view(false)).signIn).toBe("kept");
  expect(revoked()).toBe(false);

  // Two more: each one spends the sign-in and gets the next.
  for (const _ of [1, 2]) {
    expect((await updates().start()).run).toMatchObject({ state: "working", url: "" });
    expect(await toTheEnd()).toMatchObject({ state: "done" });
  }

  expect(calls.filter((call) => call.endsWith("/device/auth"))).toHaveLength(1);
  expect(revoked()).toBe(false);
  // The container and the storage never see it.
  expect(sent.filter((body) => body.startsWith("{")).join("")).not.toContain("stays-");
  expect([...stored.values()].join("")).not.toContain("stays-");

  expect((await updates().keep(false)).signIn).toBe("each");
  expect(sent.at(-1)).toContain("token=stays-3");
  expect((await updates().start()).run?.state).toBe("approve");
});

it("asks again when the sign-in ended or a new version needs more", async () => {
  world.token = renews();
  await updates().keep(true);
  await updates().start();
  await toTheEnd();

  world.token = () => Response.json({ error: "invalid_grant" }, { status: 400 });
  expect(await updates().start()).toMatchObject({ run: { state: "approve" }, signIn: "next" });

  world.token = renews();
  await toTheEnd();
  installed.settings.FARSTEP_DEPLOYS = "on";
  expect(await updates().start()).toMatchObject({ run: { state: "approve" }, signIn: "next" });
  installed.settings.FARSTEP_DEPLOYS = "off";
});

it("keeps no sign-in to another account", async () => {
  world.token = renews();
  world.account = () => Response.json({ success: false }, { status: 403 });
  await updates().keep(true);
  await updates().start();

  expect(await toTheEnd()).toMatchObject({ state: "failed" });
  expect(sent.at(-1)).toContain("token=stays-1");
  expect((await updates().view(false)).signIn).toBe("next");
});
