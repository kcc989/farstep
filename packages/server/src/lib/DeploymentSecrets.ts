import { DeploymentSecret } from "@farstep/contract/Cloudflare";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Crypto from "./Crypto.ts";
import type * as Kv from "./Kv.ts";
import { uploadedWorker } from "./CloudflareAccount.ts";

const Stored = Schema.Struct({
  ...DeploymentSecret.fields,
  projectId: Schema.String,
  accountId: Schema.String,
  branch: Schema.String,
  store: Schema.String,
  sealed: Schema.String,
});

type Source = Pick<
  typeof Stored.Type,
  "projectId" | "repository" | "accountId" | "branch" | "store"
>;

/** Use the live pipeline record, never branch or repository names supplied by a command. */
export const production = (run: {
  readonly pipeline: {
    readonly branch: string;
    readonly repository: string;
    readonly preview?: boolean;
  };
  readonly projectId: string;
  readonly defaultBranch: string;
  readonly store: string;
  readonly fork?: string | null;
  readonly accountId?: string | null;
  readonly previewOf?: string;
}): Source | null => {
  const { projectId, pipeline, store, accountId } = run;

  if (
    run.fork != null ||
    run.previewOf !== undefined ||
    pipeline.preview ||
    !accountId ||
    pipeline.branch !== run.defaultBranch
  )
    return null;

  return { projectId, repository: pipeline.repository, branch: pipeline.branch, store, accountId };
};

export const target = (
  ci: string | undefined,
  preview: string | null,
  request: Request,
  source: Source,
) => {
  const url = new URL(request.url);

  if (
    ci !== "deploy" ||
    preview !== null ||
    url.origin !== "https://api.cloudflare.com" ||
    !url.pathname.startsWith(`/client/v4/accounts/${source.accountId}/workers/scripts/`)
  )
    return null;

  return uploadedWorker(request.method, url);
};

const prefix = "production-binding:";

const at = ({ repository, worker, name }: DeploymentSecret) =>
  prefix + JSON.stringify([repository, worker, name]);

export const make = (
  kv: Pick<Effect.Success<typeof Kv.make>, "list" | "put" | "remove">,
  dataKey: () => Redacted.Redacted<string>,
) => {
  const rows = kv.list(Stored, prefix);

  return {
    list: () =>
      rows.pipe(
        Effect.map((items) =>
          items.map(([, { repository, worker, name }]) => ({ repository, worker, name })),
        ),
      ),
    remove: (key: DeploymentSecret) => kv.remove(at(key)),
    save: (source: Source, worker: string, name: string, value: string) =>
      Effect.gen(function* () {
        if (!/^[a-z0-9-]{1,63}$/.test(worker) || worker.startsWith("fsp-"))
          return "Use a production Worker name, not a preview name.";

        if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name) || name === "FARSTEP_PREVIEW")
          return "Use a production binding name of up to 64 uppercase letters, digits or underscores.";

        if (!value.trim() || new TextEncoder().encode(value).length > 5120)
          return "Enter a value of up to 5 KB.";
        const key = dataKey();

        if (!/^[a-f0-9]{64}$/i.test(Redacted.value(key)))
          return "The deployment data key is unavailable.";
        const sealed = yield* Crypto.encrypt(key, value);
        const entry = { ...source, worker, name, sealed };
        yield* kv.put(Stored, at(entry), entry);

        return null;
      }),
    bindings: (source: Source, worker: string) =>
      Effect.gen(function* () {
        const bindings: Array<{ name: string; text: string }> = [];

        for (const [, row] of yield* rows) {
          if (
            row.worker !== worker ||
            row.repository !== source.repository ||
            row.projectId !== source.projectId ||
            row.store !== source.store ||
            row.accountId !== source.accountId ||
            row.branch !== source.branch
          )
            continue;
          const text = yield* Crypto.opened(dataKey(), row.sealed);

          if (text === null) return null;
          bindings.push({ name: row.name, text });
        }

        return bindings;
      }),
  };
};

const Metadata = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));
const object = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** Re-encode the multipart body with a fresh boundary. Never reuse a command's framing. */
export const bind = async (
  request: Request,
  headers: Headers,
  secrets: ReadonlyArray<{ name: string; text: string }>,
) => {
  const form = await request.formData();
  const part = form.get("metadata");

  if (part === null || form.getAll("metadata").length !== 1) return null;

  const metadata = Option.getOrNull(
    Schema.decodeUnknownOption(Metadata)(await new Response(part).text()),
  );

  if (metadata === null) return null;
  const old = metadata["bindings"] ?? [];

  if (!Array.isArray(old)) return null;

  const bindings = old.filter(
    (item) => !object(item) || !secrets.some(({ name }) => name === item["name"]),
  );

  for (const { name, text } of secrets) bindings.push({ type: "secret_text", name, text });
  form.set(
    "metadata",
    new Blob([JSON.stringify({ ...metadata, bindings })], { type: "application/json" }),
  );
  const clean = new Headers(headers);

  for (const key of ["content-length", "content-type", "content-encoding", "transfer-encoding"])
    clean.delete(key);

  return new Request(request.url, { method: request.method, headers: clean, body: form });
};
