import { DeploymentUpdate, UpdateChange, UpdateRun } from "@farstep/contract/Update";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Builder from "./Builder.ts";
import * as Changelog from "./Changelog.ts";
import BUNDLED_SCOPES from "./cloudflare-scopes.json" with { type: "json" };
import * as Crypto from "./Crypto.ts";

/**
 * An update of this Farstep that an admin starts in the app, with no terminal. It runs in the
 * Vault Worker (vault/worker.ts), and the deploy replaces that Worker too, so each step is stored
 * and an alarm goes on from there.
 *
 * 1. approve: a sign-in on Cloudflare's own page, with a code. The same sign-in as `npx farstep`.
 *    Nothing that can change Farstep stays in the account between updates, unless an admin turned
 *    on "Stay signed in to Cloudflare". Then the sign-in stays here, sealed, and the next update
 *    starts with 2.
 * 2. make, start, watch: a temporary container in the account runs the setup of the new version.
 * 3. clean: the container and its Worker go away, and the access is handed back. The container never
 *    gets the sign-in that stays, only an access that ends by itself.
 */

/** Cloudflare's public client for command line tools, as in Alchemy's sign-in. It has no secret. */
const CLIENT_ID = "cbca97e7-c331-4cdd-8fd8-e25a451b98bf";
const OAUTH = "https://dash.cloudflare.com/oauth2";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** scripts/setup.ts says this when it begins to change what runs. */
export const DEPLOY_STEP = "Putting the new version in place";

/** What scripts/setup.ts leaves on the Vault Worker, so that a later update can do the same setup. */
export const Installed = Schema.Struct({
  /** Such as "kcc989/farstep". */
  repository: Schema.String,
  branch: Schema.String,
  version: Schema.String,
  /** When the version was made, in epoch milliseconds. */
  at: Schema.Number,
  /** The lines of the copy's .env, without secrets. */
  settings: Schema.Record(Schema.String, Schema.String),
});

export type Installed = typeof Installed.Type;

export const installedOf = (text: string): Installed | null =>
  Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(Installed))(text));

/* ---------- newer versions ---------- */

const Entry = Schema.Struct({ version: Schema.String, title: Schema.String, at: Schema.Number });

type Entry = typeof Entry.Type;

const Feed = Schema.Struct({
  checkedAt: Schema.Number,
  entries: Schema.Array(Entry),
  problem: Schema.NullOr(Schema.String),
});

type Feed = typeof Feed.Type;

/** What the changelogs of the newest version and of the one that runs say. */
const Notes = Schema.Struct({
  /** Both versions, to know when to read them again. */
  of: Schema.String,
  /** Null: this repository has no changelog. */
  changes: Schema.NullOr(Schema.Array(UpdateChange)),
  recent: Schema.Array(UpdateChange),
});

type Notes = typeof Notes.Type;

/** As many as the storage and the page can hold well. */
const MOST_CHANGES = 100;
const MOST_RECENT = 15;

const unescaped = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

/** The commits in GitHub's public feed of a branch, the newest first. It needs no sign-in. */
export const commitsIn = (feed: string): ReadonlyArray<Entry> =>
  feed
    .split("<entry>")
    .slice(1)
    .flatMap((entry) => {
      const version = /Commit\/([0-9a-f]{40})</.exec(entry)?.[1];
      const at = Date.parse(/<updated>([^<]+)</.exec(entry)?.[1] ?? "");
      // <title> is cut short. The first line of the message is whole, and escaped two times.
      const line = /<content[^>]*>\s*&lt;pre[^\n]*?&gt;([^\n]*)/.exec(entry)?.[1] ?? "";

      const title = unescaped(unescaped(line))
        .replace(/<\/pre>.*$/, "")
        .replace(/\s*\(#\d+\)\s*$/, "")
        .trim();

      return version === undefined || Number.isNaN(at) || title === ""
        ? []
        : [{ version, at, title }];
    });

/** What is newer than the version that runs. The feed has only the last 20 or so. */
export const newerThan = (
  { version, at }: Pick<Installed, "version" | "at">,
  entries: ReadonlyArray<Entry>,
) => {
  const index = entries.findIndex((entry) => entry.version === version);

  // Not there: it is older than the feed, or a kept feed is older than it.
  const newer = index === -1 ? entries.filter((entry) => entry.at > at) : entries.slice(0, index);

  return {
    changes: newer.map((entry): UpdateChange => ({ title: entry.title, at: entry.at })),
    more: index === -1 && newer.length > 0 && newer.length === entries.length,
  };
};

/**
 * What the Worker answers for the object that keeps the update. That object goes on with the code and
 * the version from before the update for as long as the apps ask it often, and would offer the update
 * that just went in again. The Worker is the new one at once.
 */
export const asRunning = (
  update: DeploymentUpdate,
  running: Pick<Installed, "version"> | null,
): DeploymentUpdate =>
  running === null || update.version === running.version
    ? update
    : { ...update, version: running.version, changes: [], more: false, recent: [] };

/** Without a changelog: the first lines of the commits, less those that name only a branch. */
const inCommits = (changes: ReadonlyArray<UpdateChange>) =>
  changes.filter(({ title }) => !/^Merge (pull request|branch|remote-tracking) /.test(title));

/* ---------- the run ---------- */

const Stored = Schema.Struct({
  ...UpdateRun.fields,
  /** When the version it installs was made. */
  at: Schema.Number,
  stage: Schema.Literals(["approve", "make", "start", "watch", "clean", "over"]),
  /** When the stage began. */
  since: Schema.Number,
  /** Tries of this stage that failed. */
  tries: Schema.Number,
  /** Containers that Cloudflare stopped. */
  lost: Schema.Number,
  /** Sealed: the code to ask for the token with, then the token. Empty when it is handed back. */
  secret: Schema.String,
  /** Seconds between two questions for the token. */
  interval: Schema.Number,
  /** When the person no longer can approve. */
  until: Schema.Number,
  /** The temporary Worker: its address, and its key, sealed. */
  worker: Schema.NullOr(Schema.Struct({ url: Schema.String, key: Schema.String })),
  /** The person closed the message of an update that failed. */
  hidden: Schema.Boolean,
  /** The permissions it asks for. Missing in a run from before this, as is `kept`. */
  scope: Schema.optional(Schema.String),
  /** The access comes from the sign-in that stays, so it must not be handed back. */
  kept: Schema.optional(Schema.Boolean),
});

type Stored = typeof Stored.Type;

/** The sign-in that stays between updates. */
const Kept = Schema.Struct({
  /** Sealed. Cloudflare gives a new one each time it is used, and the old one is worth nothing then. */
  secret: Schema.String,
  /** The permissions it has. */
  scope: Schema.String,
});

type Kept = typeof Kept.Type;

export interface Store {
  readonly get: (key: string) => Promise<string | undefined>;
  readonly put: (key: string, value: string) => Promise<void>;
  readonly remove: (key: string) => Promise<void>;
  /** Calls `tick` after this many milliseconds, also in a newer version of this code. */
  readonly wake: (ms: number) => Promise<void>;
}

export interface Settings {
  /** Seals the access in storage. */
  readonly key: string;
  readonly prefix: string;
  readonly stage: string;
  readonly accountId: string;
  /** Null: another place deploys this copy. */
  readonly installed: Installed | null;
  /** The first script in the container (builder/update.sh). */
  readonly script: string;
  /** builder/worker.ts as JavaScript. */
  readonly worker: () => string;
}

const RUN = "run";
const FEED = "feed";
const NOTES = "notes";
const KEPT = "kept";

/** "on": the admin wants the sign-in to stay. */
const KEEP = "keep";

const MINUTE = 60_000;

/** A look at GitHub is good for this long. */
const FRESH_MS = 30 * MINUTE;

/** A person may ask for a new look this often. */
const REFRESH_MS = 20_000;

/** The first run of an update also builds images, which takes some minutes. */
const LONGEST_MS = 40 * MINUTE;

const DONE_SHOWN_MS = 60 * MINUTE;

/** So long after an update, the sidebar does not ask for the next one. */
const CALM_MS = 3 * 60 * MINUTE;

const Scopes = Schema.Struct({
  base: Schema.Array(Schema.String),
  cost: Schema.Array(Schema.String),
  deploys: Schema.Array(Schema.String),
});

const Device = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.optional(Schema.Number),
});

const Token = Schema.Struct({
  access_token: Schema.String,
  /** Only with the scope "offline_access". */
  refresh_token: Schema.optional(Schema.String),
});

const Refused = Schema.Struct({ error: Schema.String });

const messageOf = (error: Error) => error.message.slice(0, 300);

const asError = Schema.is(Schema.instanceOf(Error));

const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const shown = (run: Stored | null): UpdateRun | null => {
  if (run === null || run.hidden) return null;

  if (run.state === "done" && Date.now() - (run.finishedAt ?? 0) > DONE_SHOWN_MS) return null;

  const { state, version, code, url, steps, startedAt, finishedAt, problem, detail } = run;

  return { state, version, code, url, steps, startedAt, finishedAt, problem, detail };
};

const stageOf = (run: Stored, stage: Stored["stage"]): Stored => ({
  ...run,
  stage,
  since: Date.now(),
  tries: 0,
});

const working = (run: Stored): Stored => ({
  ...stageOf(run, "make"),
  state: "working",
  steps: ["Starting a container"],
});

const oauth = (path: string, body: Record<string, string>) =>
  fetch(`${OAUTH}/${path}`, {
    method: "POST",
    body: new URLSearchParams({ client_id: CLIENT_ID, ...body }),
    signal: AbortSignal.timeout(20_000),
  });

/** What the version to install asks for. A newer one can need more than this one knows. */
const scopesOf = async (from: Installed, version: string) => {
  const response = await fetch(
    `https://raw.githubusercontent.com/${from.repository}/${version}/packages/server/src/lib/cloudflare-scopes.json`,
    { signal: AbortSignal.timeout(15_000) },
  );

  if (!response.ok && response.status !== 404) throw new Error("GitHub did not answer.");

  const lists = response.ok
    ? Schema.decodeUnknownSync(Scopes)(await response.json())
    : BUNDLED_SCOPES;

  return [
    ...new Set([
      ...lists.base,
      ...(from.settings["FARSTEP_COST"] === "on" ? lists.cost : []),
      ...(from.settings["FARSTEP_DEPLOYS"] === "on" ? lists.deploys : []),
    ]),
  ].join(" ");
};

/** The update is over for the person. What is left to clean up goes on. */
const failed = (run: Stored, problem: string, detail: string | null = null): Stored => ({
  ...stageOf(run, "clean"),
  state: "failed",
  finishedAt: Date.now(),
  code: "",
  url: "",
  problem,
  detail,
});

export const make = (store: Store, settings: Settings) => {
  const { installed } = settings;
  const key = Redacted.make(settings.key);
  const seal = (text: string) => Effect.runPromise(Crypto.encrypt(key, text));

  const unseal = async (text: string) =>
    text === "" ? null : Effect.runPromise(Crypto.opened(key, text));

  // The last part makes it a name that a project's deploy step cannot touch (lib/VaultGuard.ts):
  // the container behind it holds the access.
  const name = `${settings.prefix}-updater-${settings.stage.toLowerCase()}-temp`;

  const load = async <S extends Schema.Codec<unknown, unknown>>(schema: S, at: string) => {
    const raw = await store.get(at);

    return raw === undefined
      ? null
      : Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw));
  };

  const save = (run: Stored) =>
    store.put(RUN, Schema.encodeSync(Schema.fromJsonString(Stored))(run));

  const keepSignIn = async (secret: string, scope: string) =>
    store.put(
      KEPT,
      Schema.encodeSync(Schema.fromJsonString(Kept))({ secret: await seal(secret), scope }),
    );

  /** Forgets the sign-in here, and on Cloudflare when it answers. Nobody else has it. */
  const forgetSignIn = async () => {
    const kept = await load(Kept, KEPT);

    if (kept === null) return;

    await store.remove(KEPT);

    const token = await unseal(kept.secret);

    if (token !== null)
      await oauth("revoke", { token, token_type_hint: "refresh_token" }).catch(() => null);
  };

  /** An access from the sign-in that stays. Null: a person must approve on Cloudflare. */
  const accessFromKept = async (scope: string): Promise<string | null> => {
    const kept = await load(Kept, KEPT);
    const token = kept === null ? null : await unseal(kept.secret);
    const has = new Set(kept?.scope.split(" "));

    // A new version can need a permission that the sign-in does not have.
    if (token === null || !scope.split(" ").every((one) => has.has(one))) return null;

    const response = await oauth("token", { grant_type: "refresh_token", refresh_token: token });

    // It ended, or someone removed it on Cloudflare.
    if (response.status === 400 || response.status === 401) return null;

    if (!response.ok) throw new Error(`Cloudflare answered HTTP ${response.status}`);

    const next = Schema.decodeUnknownSync(Token)(await response.json());

    // At once: the old one is spent.
    await keepSignIn(next.refresh_token ?? token, kept?.scope ?? scope);

    return next.access_token;
  };

  const signIn = async (): Promise<DeploymentUpdate["signIn"]> =>
    (await store.get(KEEP)) !== "on"
      ? "each"
      : (await store.get(KEPT)) === undefined
        ? "next"
        : "kept";

  /* One change at a time: the alarm and a person can come together. */
  let line: Promise<unknown> = Promise.resolve();

  const inLine = <T>(work: () => Promise<T>): Promise<T> => {
    const next = line.then(work, work);

    line = next.catch(() => undefined);

    return next;
  };

  const look = async (from: Installed, refresh: boolean): Promise<Feed> => {
    const last = await load(Feed, FEED);
    const age = Date.now() - (last?.checkedAt ?? 0);

    if (last !== null && age < (refresh ? REFRESH_MS : FRESH_MS)) return last;

    let next: Feed;

    try {
      const response = await fetch(
        `https://github.com/${from.repository}/commits/${encodeURIComponent(from.branch)}.atom`,
        { signal: AbortSignal.timeout(15_000) },
      );

      const entries = response.ok ? commitsIn(await response.text()) : [];

      if (entries.length === 0) throw new Error(`GitHub answered HTTP ${response.status}`);

      next = { checkedAt: Date.now(), entries, problem: null };
    } catch {
      next = {
        checkedAt: Date.now(),
        entries: last?.entries ?? [],
        problem: "Could not ask GitHub for a newer version. Try again later.",
      };
    }

    await store.put(FEED, Schema.encodeSync(Schema.fromJsonString(Feed))(next));

    return next;
  };

  /** Reads both changelogs one time for each new version. Null: GitHub did not answer. */
  const notesOf = async (from: Installed, newest: string): Promise<Notes | null> => {
    const of = `${from.version} ${newest}`;
    const last = await load(Notes, NOTES);

    if (last?.of === of) return last;

    try {
      const [mine, theirs] = await Promise.all([
        Changelog.entriesOf(from.repository, from.version),
        newest === from.version ? null : Changelog.entriesOf(from.repository, newest),
      ]);

      const have = new Set(mine.map(({ file }) => file));

      const next: Notes = {
        of,
        changes:
          theirs !== null && theirs.length === 0
            ? null
            : (theirs ?? [])
                .filter(({ file }) => !have.has(file))
                .slice(0, MOST_CHANGES)
                .map(({ change }) => change),
        recent: mine.slice(0, MOST_RECENT).map(({ change }) => change),
      };

      await store.put(NOTES, Schema.encodeSync(Schema.fromJsonString(Notes))(next));

      return next;
    } catch {
      return null;
    }
  };

  const view = async (refresh: boolean): Promise<DeploymentUpdate> => {
    const last = await load(Stored, RUN);
    const run = shown(last);
    const calm = last?.state === "done" && Date.now() - (last.finishedAt ?? 0) < CALM_MS;

    if (installed === null)
      return { version: null, changes: [], more: false, checkedAt: null, problem: null, run };

    const { entries, checkedAt, problem } = await look(installed, refresh);
    const newer = newerThan(installed, entries);
    const [newest] = newer.changes;

    // While an update goes on, the apps ask every few seconds and show none of this.
    const notes =
      run?.state === "working"
        ? null
        : await notesOf(
            installed,
            newest === undefined ? installed.version : (entries[0]?.version ?? installed.version),
          );

    const known = notes?.changes ?? null;

    return {
      version: installed.version,
      // Empty also for a newer version in which nobody notices a difference: it goes in with the next.
      changes: known ?? inCommits(newer.changes),
      more: known === null && newer.more,
      recent: notes?.recent ?? [],
      checkedAt,
      problem,
      run,
      signIn: await signIn(),
      calm,
    };
  };

  /* ---------- the stages ---------- */

  const approve = async (run: Stored): Promise<Stored> => {
    const code = await unseal(run.secret);

    if (code === null || Date.now() > run.until)
      return failed({ ...run, secret: "" }, "The sign-in was not approved in time.");

    const response = await oauth("token", { grant_type: DEVICE_GRANT, device_code: code });
    const answer: Schema.Json = JSON.parse(await response.text());

    if (!response.ok) {
      const error = Option.getOrNull(Schema.decodeUnknownOption(Refused)(answer))?.error ?? "";

      if (error === "authorization_pending" || response.status >= 500) return run;

      if (error === "slow_down") return { ...run, interval: run.interval + 5 };

      return failed(
        { ...run, secret: "" },
        error === "access_denied"
          ? "The sign-in was refused on Cloudflare."
          : "The sign-in was not approved in time.",
      );
    }

    const { access_token: token, refresh_token: staying } = Schema.decodeUnknownSync(Token)(answer);
    const signed = { ...run, code: "", url: "", secret: await seal(token) };

    // Someone can have more than one account, and pick another one on Cloudflare's page.
    const account = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${settings.accountId}/workers/scripts`,
      { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) },
    ).catch(() => null);

    if (account === null || !account.ok)
      return failed(
        // The longer one, so that nothing of this sign-in stays.
        staying === undefined ? signed : { ...signed, secret: await seal(staying) },
        "This sign-in cannot change the Cloudflare account that Farstep runs in. Start again, and pick that account.",
      );

    if (staying !== undefined) await keepSignIn(staying, run.scope ?? "");

    return working({ ...signed, kept: staying !== undefined });
  };

  const makeWorker = async (run: Stored, cloudflare: Builder.Api): Promise<Stored> => {
    // One can be left from a try before this.
    await Builder.removeBuilder(cloudflare, name);

    const place = await Builder.createBuilder(cloudflare, name, settings.worker());

    return {
      ...stageOf(run, "start"),
      worker: { url: place.url, key: await seal(place.key) },
    };
  };

  const placeOf = async ({ worker }: Stored): Promise<Builder.Place> => {
    const opened = worker === null ? null : await unseal(worker.key);

    if (worker === null || opened === null) throw new Error("The temporary Worker is not known.");

    return { url: worker.url, key: opened };
  };

  const launch = async (run: Stored, from: Installed, token: string): Promise<Stored> => {
    const lines = {
      ...from.settings,
      CLOUDFLARE_ACCOUNT_ID: settings.accountId,
      // Only a deployment without an owner asks for it, and an owner started this.
      FARSTEP_CLAIM_CODE: crypto.randomUUID().replaceAll("-", ""),
    };

    await Builder.callBuilder(await placeOf(run), "/start", {
      files: [
        { path: "/build/build.sh", mode: 0o755, content: base64(settings.script) },
        {
          path: "/build/settings",
          mode: 0o600,
          content: base64(
            Object.entries(lines)
              .map(([setting, value]) => `${setting}=${value}\n`)
              .join(""),
          ),
        },
      ],
      env: {
        FARSTEP_REPOSITORY: from.repository,
        FARSTEP_BRANCH: from.branch,
        FARSTEP_VERSION: run.version,
        FARSTEP_VERSION_AT: String(run.at),
        FARSTEP_STAGE: settings.stage,
        UPDATE_TOKEN: token,
      },
    });

    return stageOf(run, "watch");
  };

  const AGAIN = "Nothing was changed. Try again.";

  /** What a stop means for the version that runs. */
  const afterStop = ({ steps }: Stored) =>
    steps.includes(DEPLOY_STEP)
      ? "It had begun to change Farstep, so some parts can be new. Try again to finish it."
      : AGAIN;

  const watch = async (run: Stored, token: string): Promise<Stored> => {
    const status = await Builder.callBuilder<Builder.BuildStatus>(await placeOf(run), "/status");
    const steps = status.steps.length === 0 ? run.steps : status.steps;
    const seen: Stored = { ...run, steps, tries: 0 };

    if (status.exitCode === 0)
      return { ...stageOf(seen, "clean"), state: "done", finishedAt: Date.now() };

    if (status.exitCode !== null)
      return failed(
        seen,
        `The update stopped. ${afterStop(seen)}`,
        status.tail.replaceAll(token, "(access)").trim(),
      );

    if (!status.started) {
      if (run.lost > 0)
        return failed(run, `Cloudflare stopped the container two times. ${afterStop(run)}`);

      // The setup can run again from its start.
      return { ...stageOf(run, "start"), lost: run.lost + 1 };
    }

    return seen;
  };

  const clean = async (run: Stored, token: string | null): Promise<Stored> => {
    if (token !== null) {
      // No step: it ended before there was a container.
      if (run.steps.length > 0)
        await Builder.removeBuilder(Builder.api({ token, accountId: settings.accountId }), name);

      // To hand back the access would end the sign-in that stays too.
      const gone = run.kept === true ? null : await oauth("revoke", { token });

      if (gone !== null && !gone.ok) throw new Error(`Cloudflare answered HTTP ${gone.status}`);
    }

    return { ...stageOf(run, "over"), secret: "", worker: null };
  };

  /** How often a stage may fail, and how long it waits before the next try. */
  const PATIENCE = {
    approve: { tries: 60, wait: 5000 },
    make: { tries: 3, wait: 5000 },
    // A new address can take some minutes to answer.
    start: { tries: 60, wait: 5000 },
    watch: { tries: 60, wait: 5000 },
    clean: { tries: 10, wait: 30_000 },
    over: { tries: 0, wait: 0 },
  };

  const step = async (run: Stored): Promise<Stored> => {
    if (run.stage === "over") return run;

    if (run.stage === "approve") return approve(run);

    const token = await unseal(run.secret);

    if (run.stage === "clean") return clean(run, token);

    if (token === null || installed === null)
      return failed(run, `The update stopped. ${afterStop(run)}`);

    if (Date.now() - run.startedAt > LONGEST_MS)
      return failed(run, `The update took too long. ${afterStop(run)}`);

    switch (run.stage) {
      case "make":
        return makeWorker(run, Builder.api({ token, accountId: settings.accountId }));
      case "start":
        return launch(run, installed, token);
      case "watch":
        return watch(run, token);
    }
  };

  const givenUp = (run: Stored, error: Error): Stored => {
    if (run.stage !== "clean") {
      const token = run.stage === "approve" ? { ...run, secret: "" } : run;

      return failed(
        token,
        `Cloudflare refused a step or did not answer. ${afterStop(run)}`,
        messageOf(error),
      );
    }

    const left = `Farstep could not remove the temporary Worker "${name}". Delete it on Cloudflare, under Workers & Pages.`;

    return {
      ...stageOf(run, "over"),
      secret: "",
      worker: null,
      problem: run.problem === null ? left : `${run.problem} ${left}`,
    };
  };

  const advance = async (run: Stored) => {
    let next: Stored;

    try {
      next = await step(run);
    } catch (cause) {
      const error = asError(cause) ? cause : new Error(String(cause));
      const tries = run.tries + 1;

      next = tries < PATIENCE[run.stage].tries ? { ...run, tries } : givenUp(run, error);
    }

    await save(next);

    if (next.stage === "over") return next;

    await store.wake(
      next.tries > 0
        ? PATIENCE[next.stage].wait
        : next.stage === "approve"
          ? next.interval * 1000
          : next.stage === "watch"
            ? 4000
            : 0,
    );

    return next;
  };

  return {
    view,

    /** One step of the update that goes on, from the alarm. */
    tick: () =>
      inLine(async () => {
        const run = await load(Stored, RUN);

        if (run !== null && run.stage !== "over") await advance(run);
      }),

    /** Asks Cloudflare for a sign-in, which the person approves on its page. */
    start: async (): Promise<DeploymentUpdate> => {
      await inLine(async () => {
        if (installed === null) return;

        let last = await load(Stored, RUN);

        if (last?.state === "approve" || last?.state === "working") return;

        // What the last one left goes first.
        if (last?.stage === "clean") last = await advance(last);

        const now = Date.now();
        const { entries } = await look(installed, true);
        const newest = entries[0];

        if (newest === undefined || newerThan(installed, entries).changes.length === 0) return;

        const run: Stored = {
          state: "approve",
          version: newest.version,
          at: newest.at,
          code: "",
          url: "",
          steps: [],
          startedAt: now,
          finishedAt: null,
          problem: null,
          detail: null,
          stage: "approve",
          since: now,
          tries: 0,
          lost: 0,
          secret: "",
          interval: 5,
          until: now,
          worker: null,
          hidden: false,
        };

        try {
          const scope = await scopesOf(installed, newest.version);
          const access = await accessFromKept(scope);

          if (access !== null) {
            await save(working({ ...run, scope, kept: true, secret: await seal(access) }));
            await store.wake(0);

            return;
          }

          // It is of no use any more, and the approval brings a new one.
          await forgetSignIn();

          const keep = (await store.get(KEEP)) === "on";

          const response = await oauth("device/auth", {
            scope: keep ? `${scope} offline_access` : scope,
          });

          if (!response.ok) throw new Error(`Cloudflare answered HTTP ${response.status}`);

          const device = Schema.decodeUnknownSync(Device)(await response.json());
          const url = new URL(device.verification_uri_complete);

          if (url.origin !== new URL(OAUTH).origin)
            throw new Error("Not an address of Cloudflare.");

          const interval = Math.max(device.interval ?? 5, 1);

          await save({
            ...run,
            scope,
            code: device.user_code,
            url: url.href,
            secret: await seal(device.device_code),
            interval,
            until: now + device.expires_in * 1000,
          });
          await store.wake(interval * 1000);
        } catch (cause) {
          await save({
            ...failed(run, "Could not ask Cloudflare for a sign-in. Try again."),
            stage: "over",
            detail: asError(cause) ? messageOf(cause) : null,
          });
        }
      });

      return view(false);
    },

    /** Keeps the sign-in of the next update, or removes the one that is here. */
    keep: async (on: boolean): Promise<DeploymentUpdate> => {
      await inLine(async () => {
        let run = await load(Stored, RUN);

        if (run?.stage === "clean") run = await advance(run);

        // The one that goes on needs its access to the end, and asked for it already.
        if (run?.state === "approve" || run?.state === "working" || run?.stage === "clean") return;

        await (on ? store.put(KEEP, "on") : store.remove(KEEP));

        if (!on) await forgetSignIn();
      });

      return view(false);
    },

    /** Stops the wait for the approval, or closes the message of an update that ended. */
    cancel: async (): Promise<DeploymentUpdate> => {
      await inLine(async () => {
        const run = await load(Stored, RUN);

        if (run === null || run.state === "working") return;

        await (run.stage === "clean" ? save({ ...run, hidden: true }) : store.remove(RUN));
      });

      return view(false);
    },
  };
};
