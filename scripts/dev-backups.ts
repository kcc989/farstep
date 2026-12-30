import {
  type Backup,
  BackupAsk,
  type BackupAnswer,
  type BackupJob,
  type BackupState,
  isQuiet,
} from "@farstep/contract/Backup";
import * as Schema from "effect/Schema";

/** Backups for dev-api.ts: nothing is saved, and each step of a job takes some seconds. */

const HOUR = 60 * 60 * 1000;
const STEP_MS = Number(process.env["FARSTEP_DEV_BACKUP_STEP"] ?? 2500);

let backups: ReadonlyArray<Backup> = [
  { id: "bak_2", kind: "daily", at: Date.now() - 9 * HOUR, bytes: 48_213_004 },
  { id: "bak_1", kind: "manual", at: Date.now() - 80 * HOUR, bytes: 41_870_118 },
];

let daily = true;
let keySaved = false;
let job: { kind: "backup" | "restore"; at: number; from: number } | null = null;
let restored: BackupState["restored"] = null;

const STEPS = {
  backup: ["read"],
  restore: ["check", "before", "clear", "write", "finish"],
} as const;

const add = (kind: Backup["kind"], at = Date.now()) => {
  const id = `bak_${crypto.randomUUID().slice(0, 8)}`;

  backups = [{ id, kind, at, bytes: 48_400_000 }, ...backups].toSorted((a, b) => b.at - a.at);

  return id;
};

const jobNow = (): BackupJob | null => {
  if (job === null) return null;

  const steps = STEPS[job.kind];
  const gone = (Date.now() - job.at) / STEP_MS;
  const step = steps[Math.floor(gone)];

  if (step !== undefined)
    return {
      kind: job.kind,
      step,
      part: gone % 1,
      startedAt: job.at,
      problem: null,
      halfway: step === "clear" || step === "write" || step === "finish",
    };

  if (job.kind === "backup") add("manual");
  else {
    add("before", job.at);
    restored = { at: Date.now(), from: job.from };
  }

  job = null;

  return null;
};

const stateNow = (): BackupState => {
  const now = jobNow();

  return { backups, daily, keySaved, job: now, restored };
};

export const isRestoring = () => {
  const now = jobNow();

  return now !== null && !isQuiet(now);
};

export const askBackups = async (request: Request, url: URL): Promise<Response> => {
  if (request.method === "PUT") return new Response(null, { status: 204 });

  if (request.method === "GET")
    return url.pathname.includes("/file/")
      ? new Response("a sample, not a backup")
      : Response.json(stateNow());

  const ask = Schema.decodeUnknownSync(BackupAsk)(await request.json());

  const more = BackupAsk.match(ask, {
    Make: () => {
      job = { kind: "backup", at: Date.now(), from: 0 };

      return {};
    },
    Daily: ({ on }) => {
      daily = on;

      return {};
    },
    Key: () => ({ key: Array.from({ length: 13 }, () => "DEV0").join("-") }),
    KeySaved: () => {
      keySaved = true;

      return {};
    },
    Remove: ({ id }) => {
      backups = backups.filter((backup) => backup.id !== id);

      return {};
    },
    Download: ({ id }) => ({ path: `/backup/file/${id}` }),
    Upload: () => ({ id: "bak_upload" }),
    Uploaded: ({ key }) =>
      key.length < 52
        ? { problem: "A recovery key has 52 letters and digits. Check what you typed." }
        : { id: add("uploaded", Date.now() - 30 * HOUR) },
    Restore: ({ id }) => {
      job = {
        kind: "restore",
        at: Date.now(),
        from: backups.find((backup) => backup.id === id)?.at ?? 0,
      };

      return {};
    },
    Again: () => ({}),
    PutBack: () => ({}),
    Dismiss: () => {
      job = null;

      return {};
    },
  });

  return Response.json({ ...more, state: stateNow() } satisfies BackupAnswer);
};
