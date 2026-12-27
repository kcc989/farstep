import { ProjectId } from "@farstep/contract/Ids";
import { MAX_FILE_BYTES } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { HtmlFiles } from "effect/ui/html";
import { ApiClient } from "./ApiClient.ts";
import { FilesTag } from "./Rpc.ts";
import * as Session from "./Session.ts";

/** The HTTP address of one project file. Bytes skip RPC: they stream to and from storage. */
const fileUrl = (projectId: string, path: string) =>
  `${Session.apiUrl()}/files/${encodeURIComponent(projectId)}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

const authorization = () => Session.apiHeaders();

/** Store one file at a path of project storage; fails with a message for the owner. */
export const putFile = (projectId: string, path: string, file: File) =>
  Effect.gen(function* () {
    if (file.size > MAX_FILE_BYTES)
      return yield* Effect.fail(`${file.name} is over ${MAX_FILE_BYTES / 1_000_000} MB.`);

    const response = yield* Effect.tryPromise(() =>
      fetch(fileUrl(projectId, path), {
        method: "PUT",
        headers: {
          ...authorization(),
          "content-type": file.type || "application/octet-stream",
        },
        body: file,
      }),
    ).pipe(Effect.mapError(() => `${file.name} was not uploaded.`));

    if (!response.ok) {
      const text = yield* Effect.tryPromise(() => response.text()).pipe(
        Effect.orElseSucceed(() => ""),
      );

      return yield* Effect.fail(text.trim() || `Upload failed (${response.status}).`);
    }
  });

/** The bytes of a stored file. `as` names the screen of an extension that asks for it. */
export const readFile = (
  projectId: string,
  path: string,
  as: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${fileUrl(projectId, path)}?${new URLSearchParams(as)}`, { headers: authorization() }),
    );

    if (!response.ok) return yield* Effect.fail(`Not loaded (${response.status}).`);

    return yield* Effect.tryPromise(() => response.blob());
  });

/** Where a file goes in a folder: a file of an uploaded folder keeps its place in it. */
const placeOf = (folder: string, file: File) => {
  const own = file.webkitRelativePath === "" ? file.name : file.webkitRelativePath;

  return folder === "" ? own : `${folder}/${own}`;
};

/** Files a folder holds that nobody means to share: Finder's notes and git's own data. */
const isClutter = (file: File) =>
  file.name === ".DS_Store" || `/${file.webkitRelativePath}`.includes("/.git/");

export const UploadResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

/** Upload files into a folder of project storage; `pin` pins each one once it is stored. */
export class UploadFiles extends Command.Service<UploadFiles>()("farstep/UploadFiles", {
  args: {
    projectId: Schema.String,
    folder: Schema.String,
    files: Schema.Array(Schema.instanceOf(File)),
    pin: Schema.Boolean,
  },
  success: UploadResult,
  invalidates: () => [FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ projectId, folder, files, pin }) =>
        Effect.forEach(
          files.filter((file) => !isClutter(file)),
          (file) =>
            Effect.gen(function* () {
              const path = placeOf(folder, file);

              yield* putFile(projectId, path, file);

              if (pin)
                yield* client
                  .PinFile({ projectId: ProjectId.make(projectId), path, pinned: true })
                  .pipe(Effect.mapError(() => `${file.name} was uploaded but not pinned.`));
            }),
          { concurrency: 3, discard: true },
        ).pipe(
          Effect.match({
            onSuccess: () => ({ ok: true, error: null }),
            onFailure: (error) => ({ ok: false, error }),
          }),
        );
    }),
  );
}

/** Save a project file to this device. */
export const DownloadFile = Command.make(
  "farstep/DownloadFile",
  { args: { projectId: Schema.String, path: Schema.String } },
  ({ projectId, path }) =>
    Effect.gen(function* () {
      const blob = yield* readFile(projectId, path);
      const name = path.split("/").at(-1) ?? "file";

      yield* HtmlFiles.download(new File([blob], name, { type: blob.type }));
    }).pipe(Effect.ignore),
);
