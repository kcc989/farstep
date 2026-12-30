import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import {
  type Backup,
  type BackupAnswer,
  BackupAsk,
  type BackupJob,
  BackupKind,
  type BackupState,
  BackupStep,
  BACKUP_PATH,
  UPLOAD_PART,
} from "@farstep/contract/Backup";
import { repositoryHost } from "@farstep/contract/Project";
import { gunzipSync } from "node:zlib";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import Credential from "./Credential.ts";
import { version } from "./lib/Build.ts";
import * as BackupFile from "./lib/BackupFile.ts";
import * as BackupWork from "./lib/BackupWork.ts";
import { githubStore } from "./lib/CloudflareAccount.ts";
import * as CodeRepo from "./lib/CodeRepo.ts";
import * as Crypto from "./lib/Crypto.ts";
import * as GitCopy from "./lib/GitCopy.ts";
import * as Keys from "./lib/Keys.ts";
import * as KvStore from "./lib/Kv.ts";
import * as MemoryRepo from "./lib/MemoryRepo.ts";
import { reseal } from "./lib/Reseal.ts";
import * as Spaces from "./lib/Spaces.ts";
import Owner from "./Owner.ts";
import Pipeline from "./Pipeline.ts";
import Project from "./Project.ts";
import { BackupFiles, ProjectFiles } from "./Storage.ts";
import Thread from "./Thread.ts";
import Users from "./Users.ts";

/**
 * Backups of the whole deployment, and restores (docs/backups.md). One instance, named "backups".
 * It is in no backup itself, so its list of backups stays when a restore replaces all the rest.
 *
 * A job runs in steps of a callback, and keeps its place after each: a deploy or a crash costs one
 * step. A step can run twice, so each one leaves the same behind when it does.
 */

/** A callback has 15 minutes, and a subrequest budget. */
const STEP_MS = 25_000;
const STEP_ITEMS = 100;

const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAILY = 7;
const KEEP_BEFORE = 2;
const TICKET_MS = 10 * 60 * 1000;

/** How long to wait before a step that failed runs again. After the last one a person decides. */
const WAITS = [2000, 10_000, 30_000, 60_000];

/** Bytes of one part of a backup in the bucket, and of one frame of a file or a Git pack. */
const PART = 8 * 1024 * 1024;

/** An agent at work, or a container, can be slow to stop. */
const ERASE_LIMIT = "60 seconds";

const TOKEN_SECONDS = 3600;

const Place = Schema.Struct({
  /** Bytes from the start of the file. */
  offset: Schema.Number,
  frame: Schema.Number,
});

type Place = typeof Place.Type;

const Stored = Schema.Struct({
  id: Schema.String,
  kind: BackupKind,
  at: Schema.Number,
  bytes: Schema.Number,
  /** Of its parts in the bucket, in order. */
  sizes: Schema.Array(Schema.Number),
  /** The recovery key, sealed, of a file that came from outside. Null: it is this deployment's. */
  key: Schema.NullOr(Schema.String),
});

type Stored = typeof Stored.Type;

const Making = Schema.Struct({
  id: Schema.String,
  kind: BackupKind,
  head: BackupFile.Head,
  frames: Schema.Number,
  sizes: Schema.Array(Schema.Number),
  phase: Schema.Literals(["objects", "files", "repos"]),
  /** In a storage that is too large for one call. */
  cursor: Schema.NullOr(
    Schema.Struct({
      source: Schema.Number,
      after: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
    }),
  ),
  /** The last key of the project files that is done. */
  after: Schema.NullOr(Schema.String),
  /** A project file that is only partly done. */
  file: Schema.NullOr(
    Schema.Struct({ key: Schema.String, offset: Schema.Number, etag: Schema.String }),
  ),
});

type Making = typeof Making.Type;

const Upload = Schema.Struct({
  id: Schema.String,
  parts: Schema.Array(Schema.Struct({ partNumber: Schema.Number, etag: Schema.String })),
});

const Restoring = Schema.Struct({
  /** The backup that goes back. */
  id: Schema.String,
  /** The backup of what was here before. Null: not made yet. */
  before: Schema.NullOr(Schema.String),
  phase: Schema.Literals([
    "check",
    "before",
    "list",
    "clear",
    "write",
    "wake",
    "files",
    "repos",
    "people",
  ]),
  /** An earlier restore stopped halfway, and this one puts back what was here. */
  mixed: Schema.Boolean,
  /** The device that asked for it. */
  deviceId: Schema.String,
  place: Schema.NullOr(Place),
  /** Where the people of the backup start in it: they go back last. */
  people: Schema.NullOr(Place),
  /** A project file that is only partly back. */
  upload: Schema.NullOr(Upload),
  cursor: Schema.NullOr(Schema.String),
});

type Restoring = typeof Restoring.Type;

const Job = Schema.Struct({
  startedAt: Schema.Number,
  /** Times that this step was started and did not end well. */
  tries: Schema.Number,
  problem: Schema.NullOr(Schema.String),
  making: Schema.NullOr(Making),
  restoring: Schema.NullOr(Restoring),
});

type Job = typeof Job.Type;

const Settings = Schema.Struct({
  daily: Schema.Boolean,
  /** The recovery key, sealed. */
  key: Schema.NullOr(Schema.String),
  keySaved: Schema.Boolean,
  restored: Schema.NullOr(Schema.Struct({ at: Schema.Number, from: Schema.Number })),
});

const NEW_SETTINGS: typeof Settings.Type = {
  daily: false,
  key: null,
  keySaved: false,
  restored: null,
};

const PendingUpload = Schema.Struct({ id: Schema.String, at: Schema.Number, bytes: Schema.Number });
const Ticket = Schema.Struct({ id: Schema.String, until: Schema.Number });

/** What no second try can change, in words for the person. */
class BackupProblem extends Schema.TaggedError<BackupProblem>()("BackupProblem", {
  message: Schema.String,
}) {}

const problemOf = (message: string) => new BackupProblem({ message });

const BUSY = "A backup or a restore already runs. Wait until it ends.";

const partKey = (id: string, number: number) => `${id}/${String(number).padStart(6, "0")}`;

/** The steps from which on the data is mixed when the restore stops. */
const CHANGES: ReadonlyArray<Restoring["phase"]> = [
  "clear",
  "write",
  "wake",
  "files",
  "repos",
  "people",
];

const isHalfway = ({ restoring }: Job) =>
  restoring !== null && (restoring.mixed || CHANGES.includes(restoring.phase));

/** Nobody can use the deployment: its data is mixed, or its objects are listed to be cleared. */
const isClosed = (job: Job | null) =>
  job !== null && (isHalfway(job) || job.restoring?.phase === "list");

/**
 * A restore that stopped before it changed anything lets people work again. So what it knew of the
 * data is old, and another try starts with a new backup of what is here then.
 */
const rested = (job: Job): Job =>
  job.problem !== null && job.restoring?.phase === "list" && !isHalfway(job)
    ? { ...job, restoring: { ...job.restoring, phase: "before", before: null } }
    : job;

const STEPS: Record<Restoring["phase"], BackupStep> = {
  check: "check",
  before: "before",
  list: "clear",
  clear: "clear",
  write: "write",
  wake: "finish",
  files: "finish",
  repos: "finish",
  people: "finish",
};

const ERASED = ["project", "thread", "pipeline", "owner"];
const WOKEN = ["project", "thread", "pipeline", "credential"];
const REPO_SPACES = ["memory", "code"] as const;

type RepoSpace = (typeof REPO_SPACES)[number];

const textOf = (packed: Uint8Array) => gunzipSync(packed).toString("utf8");

const again = (object: { startAgain: () => Effect.Effect<void, unknown> }) =>
  // It ends with an error each time: the object is gone before it can answer.
  object.startAgain().pipe(Effect.catchCause(() => Effect.void));

/** An error of `tryPromise` has its reason inside. */
const reasonOf = (error: Error): string =>
  error.cause instanceof Error ? reasonOf(error.cause) : error.message;

const refuse = (problem: string) => Effect.succeed({ problem });

export default class Backups extends Cloudflare.DurableObject<Backups>()(
  "Backups",
  Effect.gen(function* () {
    const users = yield* Users;
    const owners = yield* Owner;
    const projects = yield* Project;
    const threads = yield* Thread;
    const credentials = yield* Credential;
    const pipelines = yield* Pipeline;
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(BackupFiles);
    const files = yield* Cloudflare.R2.ReadWriteBucket(ProjectFiles);
    const memoryRepos = yield* MemoryRepo.Binding;
    const codeRepos = yield* CodeRepo.Binding;
    const dataKey = yield* Keys.dataKey;
    const build = yield* version;

    const people = () => users.getByName("users");

    const removeFiles = (id: string) =>
      Effect.gen(function* () {
        for (;;) {
          const { objects } = yield* bucket.list({ prefix: `${id}/` });

          if (objects.length === 0) return;

          yield* bucket.delete(objects.map(({ key }) => key));
        }
      }).pipe(Effect.orDie);

    const writeFile = (
      about: typeof BackupFile.FrameHead.cases.File.Type,
      body: Uint8Array,
      upload: Restoring["upload"],
    ) =>
      Effect.gen(function* () {
        const { contentType, custom, key, offset, size } = about;

        const options = {
          customMetadata: { ...custom },
          ...(contentType === null ? undefined : { httpMetadata: { contentType } }),
        };

        if (offset === 0 && body.length >= size) {
          yield* files.put(key, body, options);

          return null;
        }

        // From its start: a first try of the same file is let go.
        if (offset === 0 && upload !== null)
          yield* files.resumeMultipartUpload(key, upload.id).pipe(
            Effect.flatMap((old) => old.abort()),
            Effect.ignore,
          );

        const going =
          offset === 0 || upload === null
            ? yield* files.createMultipartUpload(key, options)
            : yield* files.resumeMultipartUpload(key, upload.id);

        const number = Math.floor(offset / PART) + 1;
        const { etag } = yield* going.uploadPart(number, body);

        const parts = [
          ...(offset === 0 || upload === null
            ? []
            : upload.parts.filter(({ partNumber }) => partNumber < number)),
          { partNumber: number, etag },
        ];

        if (offset + body.length < size) return { id: going.uploadId, parts };

        yield* going.complete(parts);

        return null;
      });

    const objectOf = (kind: string, name: string) => {
      switch (kind) {
        case "users":
          return people();
        case "owner":
          return owners.getByName(name);
        case "project":
          return projects.getByName(name);
        case "thread":
          return threads.getByName(name);
        case "credential":
          return credentials.getByName(name);
        case "pipeline":
          return pipelines.getByName(name);
        default:
          return null;
      }
    };

    /** The objects that this one knows. All of them are found from the people. */
    const inside = (kind: string, name: string) =>
      Effect.gen(function* () {
        const out: Array<BackupWork.Item> = [];

        if (kind === "users")
          for (const space of [...(yield* people().spaces()), Spaces.TEAM_SPACE])
            out.push(["owner", space]);

        if (kind === "owner") {
          const owner = owners.getByName(name);

          if (name !== Spaces.TEAM_SPACE) out.push(["project", Spaces.generalScope(name)]);

          for (const { id } of yield* owner.projects()) out.push(["project", id]);

          for (const id of yield* owner.credentialIds()) out.push(["credential", id]);
        }

        if (kind === "project") {
          const project = projects.getByName(name);
          const parts = yield* project.backupParts();

          for (const id of parts.threads) out.push(["thread", id]);

          for (const repo of parts.repositories)
            out.push([
              "pipeline",
              repositoryHost(repo) === "github"
                ? githubStore(name, repo.slug)
                : yield* project.codeStore(repo.slug),
            ]);
        }

        return out;
      });

    const wipe = (kind: string, name: string) =>
      Effect.gen(function* () {
        const object = objectOf(kind, name);

        if (object === null) return;

        // These also stop what runs, and take the container away.
        if (kind === "project" || kind === "thread")
          yield* (kind === "project" ? projects : threads)
            .getByName(name)
            .erase()
            .pipe(
              Effect.timeout(ERASE_LIMIT),
              Effect.catchCause((cause) =>
                Effect.logWarning(`restore: ${kind} ${name} did not stop`, cause),
              ),
            );

        yield* object.wipeStorage();
        yield* again(object);
      });

    return Effect.gen(function* () {
      const kv = yield* KvStore.make;
      const lists = BackupWork.make(kv.state.raw.storage.sql);
      const { found, work } = lists;

      const repos: Record<RepoSpace, CodeRepo.Client> = { memory: memoryRepos, code: codeRepos };

      /* ---------- what is kept ---------- */

      const settings = kv
        .get(Settings, "settings")
        .pipe(Effect.map(Option.getOrElse(() => NEW_SETTINGS)));

      const change = (next: Partial<typeof Settings.Type>) =>
        Effect.flatMap(settings, (now) => kv.put(Settings, "settings", { ...now, ...next }));

      const jobNow = kv
        .get(Job, "job")
        .pipe(Effect.map(Option.match({ onNone: () => null, onSome: rested })));

      const putJob = (job: Job | null) =>
        job === null ? kv.remove("job") : kv.put(Job, "job", job);

      // One at a time, so that a late "open" never comes after the "close" of a new try.
      const door = yield* Semaphore.make(1);

      const close = people().setRestoring(true).pipe(Semaphore.withPermit(door));

      /** Whether the deployment is closed for a reason. With none, it opens. */
      const keepsClosed = Effect.gen(function* () {
        if (isClosed(yield* jobNow)) return true;

        yield* people().setRestoring(false);

        return false;
      }).pipe(Semaphore.withPermit(door));

      const stored = (id: string) =>
        kv.get(Stored, `backup:${id}`).pipe(Effect.map(Option.getOrNull));

      const all = kv
        .list(Stored, "backup:")
        .pipe(
          Effect.map((rows) => rows.map(([, backup]) => backup).toSorted((a, b) => b.at - a.at)),
        );

      const remove = (id: string) =>
        Effect.gen(function* () {
          yield* removeFiles(id);
          yield* kv.remove(`backup:${id}`);
        });

      /** This deployment's own recovery key; made with its first use. */
      const ownKey = Effect.gen(function* () {
        const { key } = yield* settings;

        if (key !== null) return Redacted.value(yield* Crypto.decrypt(dataKey(), key));

        const made = BackupFile.newRecoveryKey();

        yield* change({ key: yield* Crypto.encrypt(dataKey(), made) });

        return made;
      }).pipe(Effect.orDie);

      const keyOf = ({ key }: Stored) =>
        key === null
          ? ownKey
          : Crypto.decrypt(dataKey(), key).pipe(Effect.map(Redacted.value), Effect.orDie);

      const accessTo = (space: RepoSpace, name: string, scope: "read" | "write") =>
        Effect.gen(function* () {
          const repo = yield* repos[space].get(name);
          const { remote } = yield* repo.info();
          const { plaintext } = yield* repo.createToken(scope, TOKEN_SECONDS);

          return { url: remote, token: plaintext } satisfies GitCopy.Remote;
        });

      const repoNames = (space: RepoSpace) =>
        Effect.gen(function* () {
          const names: Array<string> = [];
          let cursor: string | undefined;

          do {
            const page = yield* repos[space].list(
              cursor === undefined ? { limit: 100 } : { limit: 100, cursor },
            );

            names.push(...page.repos.map(({ name }) => name));
            cursor = page.cursor;
          } while (cursor !== undefined && cursor !== "");

          return names;
        });

      /* ---------- a backup ---------- */

      const begin = (kind: BackupKind) =>
        Effect.gen(function* () {
          const head = BackupFile.newHead(Date.now());

          yield* work.clear;
          yield* work.add([["users", "users"]]);

          return {
            id: head.id,
            kind,
            head,
            frames: 0,
            sizes: [],
            phase: "objects",
            cursor: null,
            after: null,
            file: null,
          } satisfies Making;
        });

      /**
       * One step of a backup. `save` keeps the place, after all that comes before it is in the
       * bucket. True: the file is whole.
       */
      const makeStep = (
        from: Making,
        save: (next: Making) => Effect.Effect<void, never, RuntimeContext>,
      ) =>
        Effect.gen(function* () {
          const seal = yield* Effect.flatMap(ownKey, (key) =>
            Effect.promise(() => BackupFile.sealOf(key, from.head)),
          );

          const until = Date.now() + STEP_MS;
          let making = from;
          let { frames } = from;
          let sizes = [...from.sizes];
          let waiting: Array<Uint8Array> = [];

          const flush = Effect.gen(function* () {
            const part = BackupFile.concat(waiting);

            if (part.length === 0) return;

            yield* bucket.put(partKey(from.id, sizes.length), part);
            sizes = [...sizes, part.length];
            waiting = [];
          });

          const add = (head: BackupFile.FrameHead, body?: Uint8Array) =>
            Effect.gen(function* () {
              waiting.push(
                yield* Effect.promise(() => BackupFile.sealFrame(seal, frames, head, body)),
              );
              frames++;

              if (waiting.reduce((total, frame) => total + frame.length, 0) >= PART) yield* flush;
            });

          const keep = (next: Partial<Making>) => {
            making = { ...making, ...next };
          };

          if (frames === 0) {
            waiting.push(new TextEncoder().encode(BackupFile.headLine(from.head)));
            yield* add(
              BackupFile.FrameHead.cases.Start.make({
                dataKey: Redacted.value(dataKey()),
                build: build(),
              }),
            );
          }

          const objects = Effect.gen(function* () {
            const next = yield* work.next(BackupWork.OBJECT_KINDS);

            if (next === null) {
              yield* listRepos;

              return keep({ phase: "files" });
            }

            const { id, kind, name } = next;
            const object = objectOf(kind, name);
            const first = making.cursor === null;
            const copied = object === null ? null : yield* object.copyStorage(making.cursor);

            if (copied !== null) {
              for (const [index, part] of copied.parts.entries())
                yield* add(
                  BackupFile.FrameHead.cases.Object.make({
                    kind,
                    name,
                    first: first && index === 0,
                    last: copied.next === null && index === copied.parts.length - 1,
                  }),
                  part,
                );

              if (copied.next !== null) return keep({ cursor: copied.next });
            }

            yield* work.add(yield* inside(kind, name));
            yield* work.done(id);
            keep({ cursor: null });
          });

          /** The copies that threads work in come last: each has only what its source lacks. */
          const listRepos = Effect.gen(function* () {
            for (const space of REPO_SPACES) {
              const names = yield* repoNames(space);

              yield* work.add(
                [...names]
                  .toSorted((a, b) => Number(isCopy(a, names)) - Number(isCopy(b, names)))
                  .map((name) => [space, name]),
              );
            }
          });

          const file = Effect.gen(function* () {
            const half = making.file;

            const key =
              half?.key ??
              (yield* files.list({
                limit: 1,
                ...(making.after === null ? undefined : { startAfter: making.after }),
              })).objects[0]?.key;

            if (key === undefined) return keep({ phase: "repos" });

            const over = () => keep({ after: key, file: null });
            const offset = half?.offset ?? 0;

            const object = yield* files.get(key, { range: { offset, length: PART } }).pipe(
              // An empty file has no such range.
              Effect.catch((cause) =>
                Effect.flatMap(files.head(key), (about) =>
                  about === null || about.size === 0 ? Effect.succeed(about) : Effect.fail(cause),
                ),
              ),
            );

            if (object === null) return over();

            // It was written again since its last part: it starts anew, and so it does in a restore.
            if (half !== null && half.etag !== object.etag) return keep({ file: null });

            const body = "bytes" in object ? yield* object.bytes() : new Uint8Array();

            yield* add(
              BackupFile.FrameHead.cases.File.make({
                key,
                size: object.size,
                offset,
                contentType: object.httpMetadata?.contentType ?? null,
                custom: object.customMetadata ?? {},
              }),
              body,
            );

            const next = offset + body.length;

            if (next >= object.size || body.length === 0) over();
            else keep({ file: { key, offset: next, etag: object.etag } });
          });

          /** One go for each repository: Git sends no pack from the middle. */
          const repo = Effect.gen(function* () {
            const next = yield* work.next(REPO_SPACES);

            if (next === null) return true;

            const { id, kind, name } = next;
            const space = kind === "memory" ? "memory" : "code";

            const remote = yield* accessTo(space, name, "read").pipe(
              Effect.catchIf(
                (error) => error.code === "NOT_FOUND",
                () => Effect.succeed(null),
              ),
            );

            // Removed since the list was made.
            if (remote !== null) {
              const refs = yield* Effect.tryPromise(() => GitCopy.refsOf(remote, "upload"));
              const source = copyOf(name);
              const tip = source === null ? null : yield* work.tipOf(space, source);

              const frame = (first: boolean, last: boolean, body: Uint8Array) =>
                add(
                  BackupFile.FrameHead.cases.Repo.make({
                    space,
                    name,
                    base: tip === null ? null : source,
                    branch: refs.branch,
                    refs: refs.refs,
                    first,
                    last,
                  }),
                  body,
                );

              yield* work.setTip(id, refs.refs[`refs/heads/${refs.branch}`] ?? null);

              if (Object.keys(refs.refs).length === 0) yield* frame(true, true, new Uint8Array());
              else {
                const pack = yield* Effect.tryPromise(() =>
                  GitCopy.packOf(remote, refs, tip === null ? [] : [tip]),
                );

                const parts = GitCopy.inParts(pack, PART);
                let first = true;
                let part = yield* Effect.tryPromise(() => parts.next());

                while (part.done !== true) {
                  const { value } = part;

                  part = yield* Effect.tryPromise(() => parts.next());
                  yield* frame(first, part.done === true, value);
                  first = false;
                }
              }
            }

            yield* work.done(id);

            return false;
          });

          let whole = false;

          for (let item = 0; item < STEP_ITEMS && Date.now() < until && !whole; item++) {
            if (making.phase === "objects") yield* objects;
            else if (making.phase === "files") yield* file;
            else whole = yield* repo;
          }

          if (whole) yield* add(BackupFile.FrameHead.cases.End.make({ frames: frames + 1 }));

          yield* flush;
          making = { ...making, frames, sizes };

          if (!whole) {
            yield* save(making);

            return false;
          }

          yield* kv.put(Stored, `backup:${from.id}`, {
            id: from.id,
            kind: from.kind,
            at: from.head.at,
            bytes: sizes.reduce((total, size) => total + size, 0),
            sizes,
            key: null,
          });
          yield* prune;

          return true;
        });

      const prune = Effect.gen(function* () {
        const backups = yield* all;

        for (const [kind, keep] of [
          ["daily", KEEP_DAILY],
          ["before", KEEP_BEFORE],
        ] as const)
          for (const { id } of backups.filter((backup) => backup.kind === kind).slice(keep))
            yield* remove(id);
      });

      /* ---------- reading a file ---------- */

      const bytesAt = (backup: Pick<Stored, "id" | "sizes">, offset: number, length: number) =>
        Effect.gen(function* () {
          const out: Array<Uint8Array> = [];
          let start = 0;

          for (const [index, size] of backup.sizes.entries()) {
            const from = Math.max(offset, start) - start;
            const to = Math.min(offset + length, start + size) - start;

            if (from < to) {
              const part = yield* bucket.get(partKey(backup.id, index), {
                range: { offset: from, length: to - from },
              });

              if (part === null)
                return yield* problemOf("A part of this backup is not in the storage any more.");

              out.push(yield* part.bytes());
            }

            start += size;
          }

          return BackupFile.concat(out);
        });

      /** The frames of a backup from a place on. */
      const reader = (backup: Stored, from: Place | null) =>
        Effect.gen(function* () {
          const start = BackupFile.readHead(yield* bytesAt(backup, 0, BackupFile.HEAD_LIMIT));

          if (start === null) return yield* problemOf("This is not a backup file of Farstep.");

          if (start.head.format > BackupFile.FORMAT)
            return yield* problemOf(
              "A newer Farstep made this backup. Update this deployment, then try again.",
            );

          const key = yield* keyOf(backup);
          const seal = yield* Effect.promise(() => BackupFile.sealOf(key, start.head));

          let place: Place = from ?? { offset: start.size, frame: 0 };
          let ahead: BackupFile.Bytes = new Uint8Array();

          const fill = (length: number) =>
            Effect.gen(function* () {
              if (ahead.length >= length) return;

              ahead = BackupFile.concat([
                ahead,
                yield* bytesAt(
                  backup,
                  place.offset + ahead.length,
                  Math.max(length, PART) - ahead.length,
                ),
              ]);
            });

          return {
            at: start.head.at,
            place: () => place,

            next: Effect.gen(function* () {
              yield* fill(4);

              const size = BackupFile.frameSize(ahead);

              if (size !== null) yield* fill(4 + size);

              if (size === null || ahead.length < 4 + size)
                return yield* problemOf("The backup file ends too early. It is not whole.");

              const last = place.offset + 4 + size === backup.bytes;
              const sealed = ahead.slice(4, 4 + size);

              const frame = yield* Effect.promise(() =>
                BackupFile.openFrame(seal, place.frame, last, sealed),
              );

              if (frame === null)
                return yield* problemOf(
                  place.frame === 0
                    ? "This recovery key does not open this backup."
                    : "The backup file is damaged, or a newer Farstep made it.",
                );

              place = { offset: place.offset + 4 + size, frame: place.frame + 1 };
              ahead = ahead.slice(4 + size);

              return frame;
            }),
          };
        });

      type Reader = Effect.Success<ReturnType<typeof reader>>;

      const startOf = (backup: Stored) =>
        Effect.gen(function* () {
          const { head } = yield* (yield* reader(backup, null)).next;

          if (!BackupFile.FrameHead.guards.Start(head))
            return yield* problemOf("The backup file is damaged.");

          return head;
        });

      /* ---------- a restore ---------- */

      const checked = (reading: Reader) =>
        Effect.gen(function* () {
          const { body, head } = yield* reading.next;

          yield* BackupFile.FrameHead.match(head, {
            Start: () => Effect.void,
            Object: ({ kind, name }) =>
              Effect.gen(function* () {
                if (objectOf(kind, name) === null)
                  return yield* problemOf(
                    "A newer Farstep made this backup. Update this deployment, then try again.",
                  );

                yield* Effect.try(() => textOf(body));
                yield* found.add([[kind, name]]);
              }),
            File: ({ key }) => found.add([["file", key]]),
            Repo: ({ name, space }) => found.add([[space, name]]),
            End: ({ frames }) =>
              frames === reading.place().frame
                ? Effect.void
                : problemOf("The backup file is damaged."),
          });

          return BackupFile.FrameHead.guards.End(head);
        });

      const writeObject = (
        { first, kind, last, name }: typeof BackupFile.FrameHead.cases.Object.Type,
        body: Uint8Array,
        oldKey: string,
      ) =>
        Effect.gen(function* () {
          const object = objectOf(kind, name);

          if (object === null) return;

          // A sign-in that is still here is newer: its provider ended the older one.
          if (kind === "credential") {
            if (first && (yield* credentials.getByName(name).isSetUp()))
              yield* found.keep(kind, name);

            if (yield* found.isKept(kind, name)) return;
          }

          const text = yield* Effect.promise(() =>
            reseal(oldKey, Redacted.value(dataKey()), textOf(body)),
          );

          yield* object.writeStorage(text, first);

          if (last) yield* again(object);
        });

      /** The repository, ready to be pushed to. A copy starts as its source is. */
      const readyRepo = (
        { base, branch, name, space }: typeof BackupFile.FrameHead.cases.Repo.Type,
        fresh: boolean,
      ) =>
        Effect.gen(function* () {
          const client = repos[space];

          if (fresh) yield* client.delete(name).pipe(Effect.ignore);

          if (base !== null) {
            if (!(yield* CodeRepo.ensureFork(client, base, name)))
              return yield* problemOf(`The backup has no repository ${base}.`);
          } else if ((yield* CodeRepo.find(client, name)) === null)
            yield* client.create(name, { setDefaultBranch: branch });

          return yield* accessTo(space, name, "write");
        });

      const writeRepo = (
        reading: Reader,
        about: typeof BackupFile.FrameHead.cases.Repo.Type,
        body: BackupFile.Bytes,
        fresh: boolean,
      ) =>
        Effect.gen(function* () {
          const remote = yield* readyRepo(about, fresh);
          const context = yield* Effect.context<RuntimeContext>();
          let now: BackupFile.Bytes | null = body;
          const at = { end: about.last };

          const more = Effect.gen(function* () {
            const frame = yield* reading.next;

            if (!BackupFile.FrameHead.guards.Repo(frame.head) || frame.head.name !== about.name)
              return yield* problemOf("The backup file is damaged.");

            at.end = frame.head.last;

            return frame.body;
          });

          const pack = async (): Promise<BackupFile.Bytes | null> => {
            const part = now ?? (at.end ? null : await Effect.runPromiseWith(context)(more));

            now = null;

            return part === null || part.length > 0 ? part : pack();
          };

          yield* Effect.tryPromise(() => GitCopy.push(remote, about, pack));

          // The repository had it all already.
          while (!at.end) yield* more;
        });

      const restoreStep = (
        from: Restoring,
        tries: number,
        save: (next: Restoring) => Effect.Effect<void, never, RuntimeContext>,
      ) =>
        Effect.gen(function* () {
          const backup = yield* stored(from.id);

          if (backup === null) return yield* problemOf("This backup was removed.");

          const until = Date.now() + STEP_MS;
          let state = from;

          const keep = (next: Partial<Restoring>) =>
            Effect.suspend(() => {
              state = { ...state, ...next };

              return save(state);
            });

          const more = (item: number) => item < STEP_ITEMS && Date.now() < until;

          switch (from.phase) {
            case "check": {
              const reading = yield* reader(backup, from.place);

              if (from.place === null) yield* found.clear;

              for (let item = 0; more(item); item++)
                if (yield* checked(reading)) return yield* keep({ phase: "before", place: null });

              return yield* keep({ place: reading.place() });
            }

            // Made by `makeStep`; the job goes on with "list" after it.
            case "before":
              return;

            case "list": {
              yield* close;

              for (let item = 0; more(item); item++) {
                const next = yield* work.next(BackupWork.OBJECT_KINDS);

                if (next === null) {
                  yield* work.allAgain;

                  return yield* keep({ phase: "clear" });
                }

                yield* work.add(yield* inside(next.kind, next.name));
                yield* work.done(next.id);
              }

              return;
            }

            case "clear": {
              yield* close;

              for (let item = 0; more(item); item++) {
                // First who gives work to others, then who does it.
                let next: BackupWork.Row | null = null;

                for (const kind of ERASED) next ??= yield* work.next([kind]);

                if (next === null) return yield* keep({ phase: "write", place: null });

                // An agent can have started another one since the list was made.
                yield* work.add(yield* inside(next.kind, next.name));
                yield* wipe(next.kind, next.name);
                yield* work.done(next.id);
              }

              return;
            }

            case "write": {
              const { dataKey: oldKey } = yield* startOf(backup);
              const reading = yield* reader(backup, from.place);

              for (let item = 0; more(item); item++) {
                const place = reading.place();
                const { body, head } = yield* reading.next;

                if (BackupFile.FrameHead.guards.End(head))
                  return yield* keep({ phase: "wake", place: null, cursor: null });

                if (BackupFile.FrameHead.guards.Object(head)) {
                  if (head.kind !== "users") yield* writeObject(head, body, oldKey);
                  else if (head.first) state = { ...state, people: place };
                }

                if (BackupFile.FrameHead.guards.File(head))
                  state = { ...state, upload: yield* writeFile(head, body, state.upload) };

                if (BackupFile.FrameHead.guards.Repo(head)) {
                  // Kept here, so a repository that fails is tried again from its own start.
                  yield* keep({ place });
                  yield* writeRepo(reading, head, body, tries > 0 && item === 0);
                }

                // The parts of a large file and the place in the backup are kept together.
                if (
                  BackupFile.FrameHead.guards.Repo(head) ||
                  (BackupFile.FrameHead.guards.File(head) && head.size > PART)
                )
                  yield* keep({ place: reading.place() });
              }

              return yield* keep({ place: reading.place() });
            }

            case "wake": {
              const { dataKey: oldKey } = yield* startOf(backup);
              const elsewhere = oldKey !== Redacted.value(dataKey());

              for (let item = 0; more(item); item++) {
                const next = yield* found.next(WOKEN);

                if (next === null) return yield* keep({ phase: "files" });

                const { id, kind, name } = next;

                if (kind === "project") yield* projects.getByName(name).restored(elsewhere);

                if (kind === "thread")
                  yield* threads.getByName(name).restored(backup.at, elsewhere);

                if (kind === "pipeline") yield* pipelines.getByName(name).restored();

                if (kind === "credential" && !(yield* found.isKept(kind, name)))
                  yield* credentials.getByName(name).restored();

                yield* found.done(id);
              }

              return;
            }

            // What came after the backup goes: files, then repositories and sign-ins.
            case "files": {
              const page = yield* files.list({
                limit: 500,
                ...(from.cursor === null ? undefined : { startAfter: from.cursor }),
              });

              const gone: Array<string> = [];

              for (const { key } of page.objects)
                if (!(yield* found.has("file", key))) gone.push(key);

              if (gone.length > 0) yield* files.delete(gone);

              const last = page.objects.at(-1)?.key;

              return yield* keep(
                page.truncated && last !== undefined
                  ? { cursor: last }
                  : { phase: "repos", cursor: null },
              );
            }

            case "repos": {
              for (const space of REPO_SPACES)
                for (const name of yield* repoNames(space))
                  if (!(yield* found.has(space, name))) yield* repos[space].delete(name);

              for (;;) {
                const next = yield* work.next(["credential"]);

                if (next === null) return yield* keep({ phase: "people" });

                if (!(yield* found.has(next.kind, next.name))) yield* wipe(next.kind, next.name);

                yield* work.done(next.id);
              }
            }

            // Last, and in one step: it lets everyone in again.
            case "people": {
              const { dataKey: oldKey } = yield* startOf(backup);
              const reading = yield* reader(backup, from.people);
              const parts: Array<string> = [];

              for (;;) {
                const { body, head } = yield* reading.next;

                if (!BackupFile.FrameHead.guards.Object(head) || head.kind !== "users")
                  return yield* problemOf("The backup file is damaged.");

                parts.push(
                  yield* Effect.promise(() =>
                    reseal(oldKey, Redacted.value(dataKey()), textOf(body)),
                  ),
                );

                if (head.last) break;
              }

              yield* people().replacePeople(parts, from.deviceId);
              yield* change({ restored: { at: Date.now(), from: backup.at } });

              return yield* putJob(null);
            }
          }
        });

      /* ---------- the job ---------- */

      /** The job waits for a person now. */
      const stopWith = (job: Job, problem: string) =>
        Effect.gen(function* () {
          yield* putJob({ ...job, problem });
          // When this fails too, the next call to the Api opens it.
          yield* keepsClosed.pipe(
            Effect.catchCause((cause) => Effect.logWarning("restore: not opened again", cause)),
          );
        });

      const step = Effect.gen(function* () {
        const job = yield* jobNow;

        if (job === null || job.problem !== null) return;

        // Counted before the work: a step that ends the whole object must not run for ever.
        if (job.tries > WAITS.length)
          return yield* stopWith(job, "This step stopped again and again. Try again later.");

        yield* putJob({ ...job, tries: job.tries + 1 });

        const save = (next: Partial<Job>) => putJob({ ...job, tries: job.tries + 1, ...next });

        const run = Effect.gen(function* () {
          const { making, restoring } = job;

          if (making !== null) {
            const over = yield* makeStep(making, (next) => save({ making: next }));

            if (!over) return;

            if (restoring === null) return yield* putJob(null);

            yield* work.clear;
            yield* work.add([["users", "users"]]);

            return yield* save({
              making: null,
              restoring: { ...restoring, before: making.id, phase: "list" },
            });
          }

          if (restoring === null) return yield* putJob(null);

          // What a restore that stopped left here is no data to keep.
          if (restoring.phase === "before")
            return yield* save(
              restoring.before === null
                ? { making: yield* begin("before") }
                : { restoring: { ...restoring, phase: "clear" } },
            );

          yield* restoreStep(restoring, job.tries, (next) => save({ restoring: next }));
        });

        const counted = Effect.gen(function* () {
          yield* run;

          const after = yield* jobNow;

          if (after !== null) yield* putJob({ ...after, tries: 0 });
        });

        yield* counted.pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("backup: a step failed", cause);

              const now = (yield* jobNow) ?? job;
              const error = Cause.squash(cause);
              const last = job.tries >= WAITS.length;

              if (error instanceof BackupProblem || last)
                yield* stopWith(
                  now,
                  error instanceof BackupProblem
                    ? error.message
                    : `It stopped after ${WAITS.length + 1} tries: ${error instanceof Error ? reasonOf(error) : "no answer"}`.slice(
                        0,
                        400,
                      ),
                );
            }),
          ),
        );

        yield* plan;
      });

      const stepTick: Alchemy.Callback<null> = yield* Alchemy.makeCallback("step", () =>
        step.pipe(Effect.orDie),
      );

      /** The next step, when there is one. */
      const plan: Effect.Effect<void, never, RuntimeContext> = Effect.gen(function* () {
        const job = yield* jobNow;

        if (job === null || job.problem !== null) return;

        const after = job.tries === 0 ? 0 : (WAITS[job.tries - 1] ?? 0);

        // Without `progress`, a callback that plans itself again waits longer each time.
        yield* stepTick.schedule("step", { after, payload: null, progress: Date.now() });
      }).pipe(Effect.orDie);

      const start = (job: Pick<Job, "making" | "restoring">) =>
        Effect.gen(function* () {
          yield* putJob({ startedAt: Date.now(), tries: 0, problem: null, ...job });
          yield* plan;
        });

      /** A job that waits for nobody can be replaced: what it left in the bucket goes. */
      const letGo = Effect.gen(function* () {
        const job = yield* jobNow;

        if (job?.making) yield* removeFiles(job.making.id);

        yield* putJob(null);
      });

      const isFree = Effect.map(
        jobNow,
        (job) => job === null || (job.problem !== null && !isHalfway(job)),
      );

      const dailyTick: Alchemy.Callback<null> = yield* Alchemy.makeCallback("daily", () =>
        Effect.gen(function* () {
          if (!(yield* settings).daily) return;

          yield* dailyTick
            .schedule("daily", { after: DAY, payload: null, progress: Date.now() })
            .pipe(Effect.orDie);

          if (!(yield* isFree)) return;

          yield* letGo;
          yield* start({ making: yield* begin("daily"), restoring: null });
        }),
      );

      /* ---------- what a person asks for ---------- */

      const progress = (job: Job) =>
        Effect.gen(function* () {
          const { making, restoring } = job;

          if (making !== null)
            switch (making.phase) {
              case "objects":
                return 0.6 * (yield* work.part(BackupWork.OBJECT_KINDS));
              case "files":
                return 0.65;
              case "repos":
                return 0.7 + 0.3 * (yield* work.part(REPO_SPACES));
            }

          const backup = restoring === null ? null : yield* stored(restoring.id);

          switch (restoring?.phase) {
            case "check":
            case "write":
              return (restoring.place?.offset ?? 0) / Math.max(1, backup?.bytes ?? 1);
            case "clear":
              return yield* work.part(ERASED);
            case "wake":
              return 0.8 * (yield* found.part(WOKEN));
            case "files":
            case "repos":
            case "people":
              return 0.9;
            default:
              return 0;
          }
        });

      const shown = Effect.gen(function* () {
        const { daily, keySaved, restored } = yield* settings;
        const job = yield* jobNow;

        const shownJob: BackupJob | null = job && {
          kind: job.restoring === null ? "backup" : "restore",
          step: job.restoring === null ? "read" : STEPS[job.restoring.phase],
          part: Math.min(1, yield* progress(job)),
          startedAt: job.startedAt,
          problem: job.problem,
          halfway: isHalfway(job),
        };

        return {
          backups: (yield* all).map(({ at, bytes, id, kind }): Backup => ({ at, bytes, id, kind })),
          daily,
          keySaved,
          job: shownJob,
          restored,
        } satisfies BackupState;
      });

      /** Files that came from outside and were never finished. */
      const dropOldUploads = Effect.gen(function* () {
        for (const [key, { at, id }] of yield* kv.list(PendingUpload, "upload:"))
          if (at < Date.now() - DAY) {
            yield* removeFiles(id);
            yield* kv.remove(key);
          }
      });

      const uploaded = (id: string, typed: string) =>
        Effect.gen(function* () {
          const pending = Option.getOrNull(yield* kv.get(PendingUpload, `upload:${id}`));

          if (pending === null) return yield* problemOf("Send the file again.");

          const key = BackupFile.readRecoveryKey(typed);

          if (key === null)
            return yield* problemOf(
              "A recovery key has 52 letters and digits. Check what you typed.",
            );

          const sizes: Array<number> = [];
          let after: string | undefined;

          for (;;) {
            const page = yield* bucket.list({
              prefix: `${id}/`,
              ...(after === undefined ? undefined : { startAfter: after }),
            });

            sizes.push(...page.objects.map(({ size }) => size));
            after = page.objects.at(-1)?.key;

            if (!page.truncated) break;
          }

          const bytes = sizes.reduce((total, size) => total + size, 0);

          if (bytes !== pending.bytes)
            return yield* problemOf("Not all of the file arrived. Send it again.");

          const about = BackupFile.readHead(
            yield* bytesAt({ id, sizes }, 0, BackupFile.HEAD_LIMIT),
          );

          const backup: Stored = {
            id,
            kind: "uploaded",
            at: about?.head.at ?? 0,
            bytes,
            sizes,
            key: yield* Crypto.encrypt(dataKey(), key),
          };

          yield* startOf(backup);
          yield* kv.put(Stored, `backup:${id}`, backup);
          yield* kv.remove(`upload:${id}`);
        });

      const answer = (ask: BackupAsk, deviceId: string) =>
        BackupAsk.match(ask, {
          Make: () =>
            Effect.gen(function* () {
              if (!(yield* isFree)) return yield* refuse(BUSY);

              yield* letGo;
              yield* start({ making: yield* begin("manual"), restoring: null });

              return {};
            }),

          Daily: ({ on }) =>
            Effect.gen(function* () {
              yield* change({ daily: on });

              if (on)
                yield* dailyTick
                  .schedule("daily", { after: 0, payload: null, progress: Date.now() })
                  .pipe(Effect.orDie);
              else yield* dailyTick.cancel("daily").pipe(Effect.ignore);

              return {};
            }),

          Key: () => Effect.map(ownKey, (key) => ({ key })),

          KeySaved: () => Effect.as(change({ keySaved: true }), {}),

          Remove: ({ id }) =>
            Effect.gen(function* () {
              const job = yield* jobNow;

              if (job?.restoring && [job.restoring.id, job.restoring.before].includes(id))
                return yield* refuse("The restore needs this backup.");

              yield* remove(id);

              return {};
            }),

          Download: ({ id }) =>
            Effect.gen(function* () {
              if ((yield* stored(id)) === null) return yield* refuse("This backup was removed.");

              for (const [key, { until }] of yield* kv.list(Ticket, "ticket:"))
                if (until < Date.now()) yield* kv.remove(key);

              const ticket = crypto.randomUUID() + crypto.randomUUID();

              yield* kv.put(Ticket, `ticket:${ticket}`, { id, until: Date.now() + TICKET_MS });

              return { path: `${BACKUP_PATH}/file/${ticket}` };
            }),

          Upload: ({ bytes }) =>
            Effect.gen(function* () {
              yield* dropOldUploads;

              const id = Crypto.newId("bak");

              yield* kv.put(PendingUpload, `upload:${id}`, { id, at: Date.now(), bytes });

              return { id };
            }),

          Uploaded: ({ id, key }) => Effect.as(uploaded(id, key), {}),

          Restore: ({ id }) =>
            Effect.gen(function* () {
              if (!(yield* isFree)) return yield* refuse(BUSY);

              if ((yield* stored(id)) === null) return yield* refuse("This backup was removed.");

              yield* letGo;
              yield* start({
                making: null,
                restoring: {
                  id,
                  before: null,
                  mixed: false,
                  phase: "check",
                  deviceId,
                  place: null,
                  people: null,
                  upload: null,
                  cursor: null,
                },
              });

              return {};
            }),

          Again: () =>
            Effect.gen(function* () {
              const job = yield* jobNow;

              if (job === null || job.problem === null) return {};

              yield* putJob({ ...job, tries: 0, problem: null });
              yield* plan;

              return {};
            }),

          PutBack: () =>
            Effect.gen(function* () {
              const job = yield* jobNow;

              if (!job?.restoring || job.problem === null || !isHalfway(job)) return {};

              const { before } = job.restoring;

              if (before === null) return yield* refuse("There is no backup from before.");

              // The lists of the restore that stopped say what can be here by now.
              yield* lists.merge;
              yield* start({
                making: null,
                restoring: {
                  id: before,
                  before,
                  mixed: true,
                  phase: "check",
                  deviceId: job.restoring.deviceId,
                  place: null,
                  people: null,
                  upload: null,
                  cursor: null,
                },
              });

              return {};
            }),

          Dismiss: () =>
            Effect.gen(function* () {
              const job = yield* jobNow;

              if (job !== null && !(yield* isFree))
                return yield* refuse("The data is mixed. Try again, or put back what was here.");

              yield* letGo;

              return {};
            }),
        });

      return {
        state: () => shown,

        /** Asked for each call that finds the deployment closed: it must not stay so for no reason. */
        keepsClosed: () => keepsClosed.pipe(Effect.orDie),

        ask: (ask: BackupAsk, deviceId: string) =>
          Effect.gen(function* () {
            const given: Omit<BackupAnswer, "state"> = yield* answer(ask, deviceId).pipe(
              Effect.catchTag("BackupProblem", ({ message }) => refuse(message)),
              Effect.orDie,
            );

            return { ...given, state: yield* shown } satisfies BackupAnswer;
          }),

        /** The bytes that part `number` of an upload must have. Null: no such upload or part. */
        uploadPart: (id: string, number: number) =>
          kv.get(PendingUpload, `upload:${id}`).pipe(
            Effect.map(Option.getOrNull),
            Effect.map((pending) => {
              const left = pending === null ? 0 : pending.bytes - number * UPLOAD_PART;

              return left > 0
                ? { key: partKey(id, number), size: Math.min(left, UPLOAD_PART) }
                : null;
            }),
          ),

        /** The parts of the file that a ticket opens. */
        file: (ticket: string) =>
          Effect.gen(function* () {
            const known = Option.getOrNull(yield* kv.get(Ticket, `ticket:${ticket}`));

            if (known === null || known.until < Date.now()) return null;

            const backup = yield* stored(known.id);

            return (
              backup && {
                at: backup.at,
                bytes: backup.bytes,
                keys: backup.sizes.map((_, index) => partKey(backup.id, index)),
              }
            );
          }),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }).pipe(
    Effect.provide(Cloudflare.R2.ReadWriteBucketBinding),
    Effect.provide(Cloudflare.Artifacts.ReadWriteNamespaceBinding),
  ),
) {}

/** The source of a copy that a thread works in, from its name (`codeForkStore`). */
const copyOf = (name: string) => {
  const end = name.lastIndexOf("--");

  return end < 1 ? null : name.slice(0, end);
};

const isCopy = (name: string, names: ReadonlyArray<string>) => {
  const source = copyOf(name);

  return source !== null && names.includes(source);
};
