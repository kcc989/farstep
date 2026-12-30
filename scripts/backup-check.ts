/**
 * A backup and a restore on a real server, from the outside (docs/backups.md).
 *
 *   FARSTEP_API=… FARSTEP_TOKEN=… bun scripts/backup-check.ts
 *   … FARSTEP_TO=<another, empty server> bun scripts/backup-check.ts
 *
 * It fills the server, makes a backup, changes everything and restores: all must be as it was, and an
 * agent must answer. With FARSTEP_TO the file goes there after that, and must do the same. Only for
 * a server on this machine or a test deployment, since a restore replaces all that is there.
 * With no model account on the server, no agent is asked.
 */
import { Api, threadsIn } from "@farstep/contract/Api";
import {
  BACKUP_PATH,
  BackupAnswer,
  BackupAsk,
  BackupState,
  UPLOAD_PART,
} from "@farstep/contract/Backup";
import type { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { Entry, ThreadEvent } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { isTestApi } from "./test-stage.ts";

const from = process.env["FARSTEP_API"] ?? "";
const to = process.env["FARSTEP_TO"] ?? "";
const token = process.env["FARSTEP_TOKEN"] ?? "";
const headers = { authorization: `Bearer ${token}` };

for (const api of [from, to])
  if (api !== "" && !isTestApi(api) && new URL(api).hostname !== "localhost")
    throw new Error("Only a server on this machine or a test deployment: a restore replaces it.");

/** The storage of a real deployment is slower than the one of a local server. */
const LIMIT = 300_000;
const LARGE = 20 * 1024 * 1024;

const must = (good: boolean, what: string) => {
  if (!good) throw new Error(`backup: ${what}`);
};

const call = async <S extends Schema.Codec<unknown, unknown>>(
  api: string,
  schema: S,
  init: RequestInit = {},
) => {
  const response = await fetch(`${api}${BACKUP_PATH}`, { ...init, headers });

  must(response.ok, `the server answered ${response.status} ${await response.clone().text()}`);

  return Schema.decodeUnknownSync(schema)(await response.json());
};

const ask = (api: string, body: BackupAsk) =>
  call(api, BackupAnswer, { method: "POST", body: JSON.stringify(body) });

/** Asks for a job, and waits until it ends. */
const done = async (api: string, what: string, body: BackupAsk) => {
  const started = Date.now();
  const { problem } = await ask(api, body);

  must(problem === undefined, `${what} was refused: ${problem}`);

  for (; Date.now() - started < LIMIT; await Bun.sleep(250)) {
    const state = await call(api, BackupState);

    if (state.job === null) {
      console.log(`backup: ${what} took ${((Date.now() - started) / 1000).toFixed(1)} s`);

      return state;
    }

    must(state.job.problem === null, `${what} stopped: ${state.job.problem}`);
  }

  throw new Error(`backup: ${what} did not end`);
};

const clientOf = (api: string) =>
  RpcClient.make(Api).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({
        url: `${api}/rpc`,
        transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)),
      }).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer])),
    ),
  );

type Client = Effect.Success<ReturnType<typeof clientOf>>;

const git = async (...args: ReadonlyArray<string>) => {
  const child = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "inherit" });
  const text = await new Response(child.stdout).text();

  must((await child.exited) === 0, `git ${args[0]} failed`);

  return text;
};

const said = (client: Client, threadId: ThreadId) =>
  client.WatchThread({ threadId }).pipe(
    Stream.filter(ThreadEvent.guards.Appended),
    Stream.map(({ entry }) => entry),
    Stream.interruptWhen(Effect.sleep("1 second")),
    Stream.runCollect,
    Effect.map((entries) =>
      entries.flatMap((entry) =>
        Entry.guards.User(entry) || Entry.guards.Assistant(entry) ? [entry.text] : [],
      ),
    ),
  );

const answers = (client: Client, threadId: ThreadId, words: string) =>
  Effect.gen(function* () {
    if ((yield* client.ListCredentials()).length === 0)
      return console.log(`backup: no model account, so no agent was asked (${words})`);

    const { length } = yield* said(client, threadId);

    yield* client.SendMessage({
      threadId,
      text: `Reply with this exact text and nothing else: ${words}`,
      requestId: crypto.randomUUID(),
    });

    for (let look = 0; look < 40; look++)
      // The model of the local server can say the words of an earlier message again.
      if ((yield* said(client, threadId)).length >= length + 2) return;

    must(false, `no agent answered (${words})`);
  });

const putFile = async (projectId: ProjectId, path: string, body: Uint8Array<ArrayBuffer>) => {
  const response = await fetch(`${from}/files/${projectId}/${path}`, {
    method: "PUT",
    headers: { ...headers, "content-type": "text/plain" },
    body,
  });

  must(response.ok, `the file ${path} was not saved: ${response.status}`);
};

const withToken = (remote: string, given: string) =>
  remote.replace("://", `://x:${given.split("?expires=")[0]}@`);

/** All that must come back, as text. */
const pictureOf = (api: string, client: Client) =>
  Effect.gen(function* () {
    const projects = yield* client.ListProjects();
    const out: Array<unknown> = [];

    for (const project of projects.toSorted((a, b) => a.id.localeCompare(b.id))) {
      const { files } = yield* client.ListFiles({ projectId: project.id });
      const heads: Array<string> = [];

      for (const { slug } of project.repositories) {
        const access = yield* client.GetCodeRepoAccess({
          projectId: project.id,
          name: slug,
          write: false,
        });

        heads.push(
          yield* Effect.promise(() => git("ls-remote", withToken(access.remote, access.token))),
        );
      }

      const sums: Array<string> = [];

      for (const { path } of files) {
        const response = yield* Effect.promise(() =>
          fetch(`${api}/files/${project.id}/${path}`, { headers }),
        );

        const bytes = yield* Effect.promise(() => response.arrayBuffer());

        sums.push(`${path} ${bytes.byteLength} ${Bun.hash(bytes)}`);
      }

      out.push({
        name: project.name,
        instructions: project.instructions,
        said: yield* said(client, project.orchestratorId),
        memory: (yield* client.ListMemory({ projectId: project.id })).filter(
          ({ path }) => path === "facts.md",
        ),
        files: sums.toSorted(),
        heads,
      });
    }

    return JSON.stringify(out, null, 1);
  });

const same = (before: string, after: string) => {
  if (before === after) return;

  const old = before.split("\n");
  const at = after.split("\n").findIndex((line, index) => line !== old[index]);

  must(
    false,
    `not as it was:\n${old.slice(at, at + 5).join("\n")}\n---\n${after
      .split("\n")
      .slice(at, at + 5)
      .join("\n")}`,
  );
};

/** A thread with an open change works on after the restore: its next push has both files, and it merges. */
const goesOn = (client: Client, projectId: ProjectId, threadId: ThreadId) =>
  Effect.gen(function* () {
    yield* client.ProbeWork({
      projectId,
      threadId,
      title: "An open change",
      files: { "two.txt": "two" },
    });
    yield* client.LandThread({ threadId });

    for (let look = 0; look < 60; look++) {
      const threads = threadsIn(yield* client.ListThreads({ projectId }));

      if (threads.find(({ id }) => id === threadId)?.change?.state === "merged") {
        const { remote, token: given } = yield* client.GetCodeRepoAccess({
          projectId,
          name: "backup-check",
          write: false,
        });

        const files = yield* Effect.promise(async () => {
          const dir = `/tmp/backup-check-${Date.now()}`;

          await git("clone", "-q", withToken(remote, given), dir);

          return git("-C", dir, "ls-files");
        });

        must(files.includes("one.txt") && files.includes("two.txt"), `main has only ${files}`);
        console.log("backup: an open change goes on after the restore, and merges");

        return;
      }

      yield* Effect.sleep("2 seconds");
    }

    must(false, "the open change did not merge after the restore");
  });

const program = Effect.gen(function* () {
  const client = yield* clientOf(from);

  const project = yield* client.CreateProject({
    name: "Backup check",
    instructions: "Keep this.",
    repositories: [],
  });

  const gone = yield* client.CreateProject({
    name: "Deleted later",
    instructions: "",
    repositories: [],
  });

  yield* client.CreateCodeRepo({ projectId: project.id, name: "backup-check" });
  yield* client.WriteMemory({ projectId: project.id, file: { path: "facts.md", content: "one" } });
  yield* answers(client, project.orchestratorId, "BEFORE");

  const large = new Uint8Array(LARGE);

  for (let at = 0; at < LARGE; at += 65_536)
    crypto.getRandomValues(large.subarray(at, at + 65_536));

  yield* Effect.promise(async () => {
    await putFile(project.id, "large.bin", large);
    await putFile(project.id, "small.txt", new TextEncoder().encode("small"));
  });

  // Its change is only in the thread's own copy of the repository. A local server has no workspaces.
  const open = isTestApi(from)
    ? yield* client.ProbeWork({
        projectId: project.id,
        threadId: null,
        title: "An open change",
        files: { "one.txt": "one" },
      })
    : null;

  const before = yield* pictureOf(from, client);

  const { backups } = yield* Effect.promise(() =>
    done(from, "the backup", BackupAsk.cases.Make.make({})),
  );

  const [backup] = backups;

  if (backup === undefined) throw new Error("backup: there is no backup");

  must(backup.bytes > LARGE, "the backup is too small");

  // Now everything changes.
  yield* answers(client, project.orchestratorId, "AFTER");
  yield* client.DeleteProject({ projectId: gone.id });

  const extra = yield* client.CreateProject({
    name: "Made later",
    instructions: "",
    repositories: [],
  });

  yield* client.CreateCodeRepo({ projectId: extra.id, name: "backup-check-later" });
  yield* client.WriteMemory({ projectId: project.id, file: { path: "facts.md", content: "two" } });
  yield* Effect.promise(async () => {
    await putFile(project.id, "small.txt", new TextEncoder().encode("changed"));
    await putFile(project.id, "later.txt", new TextEncoder().encode("later"));
  });

  const restored = yield* Effect.promise(() =>
    done(from, "the restore", BackupAsk.cases.Restore.make({ id: backup.id })),
  );

  must(restored.restored?.from === backup.at, "the restore is not noted");
  must(
    restored.backups.some(({ kind }) => kind === "before"),
    "there is no backup of what was there before",
  );
  same(before, yield* pictureOf(from, client));
  // The key of the model opens, and the chat goes on.
  yield* answers(client, project.orchestratorId, "RESTORED");
  console.log("backup: a restore brings all back, and an agent answers");

  if (open !== null) yield* goesOn(client, project.id, open.threadId);

  if (to !== "") yield* elsewhere(before, backup.id, project.orchestratorId);
});

/** The file on another server, whose data key is another one. */
const elsewhere = (before: string, id: string, threadId: ThreadId) =>
  Effect.gen(function* () {
    const { file, key } = yield* Effect.promise(async () => {
      const { path } = await ask(from, BackupAsk.cases.Download.make({ id }));
      const response = await fetch(`${from}${path}`);
      const bytes = new Uint8Array(await response.arrayBuffer());

      must(
        response.headers.get("content-disposition")?.includes("farstep-") === true,
        "the download has no name",
      );

      return { file: bytes, key: (await ask(from, BackupAsk.cases.Key.make({}))).key ?? "" };
    });

    const upload = async (bytes: Uint8Array<ArrayBuffer>, typed: string) => {
      const { id: given } = await ask(to, BackupAsk.cases.Upload.make({ bytes: bytes.length }));

      for (let number = 0; number * UPLOAD_PART < bytes.length; number++) {
        const response = await fetch(`${to}${BACKUP_PATH}/upload/${given}/${number}`, {
          method: "PUT",
          headers,
          body: bytes.slice(number * UPLOAD_PART, (number + 1) * UPLOAD_PART),
        });

        must(response.ok, `part ${number} was refused: ${response.status}`);
      }

      return {
        given: given ?? "",
        ...(await ask(to, BackupAsk.cases.Uploaded.make({ id: given ?? "", key: typed }))),
      };
    };

    yield* Effect.promise(async () => {
      const wrong = await upload(file, `${key.slice(0, -1)}${key.endsWith("0") ? "1" : "0"}`);

      must(wrong.problem !== undefined, "a wrong key opened the file");

      // It opens, as its start is good. The restore reads it all first, and changes nothing.
      const cut = await upload(file.slice(0, -100), key);

      must(cut.problem === undefined, `the cut file was refused: ${cut.problem}`);
      await ask(to, BackupAsk.cases.Restore.make({ id: cut.given }));

      for (;;) {
        const { job } = await call(to, BackupState);

        if (job?.problem) {
          must(!job.halfway, "a cut file changed something");
          console.log(`backup: a cut file is refused: ${job.problem}`);

          break;
        }

        must(job !== null, "a cut file was restored");
        await Bun.sleep(250);
      }

      const { given, problem } = await upload(file, key.toLowerCase().replaceAll("-", " "));

      must(problem === undefined, `the file was refused: ${problem}`);
      await done(to, "the restore elsewhere", BackupAsk.cases.Restore.make({ id: given }));
    });

    const there = yield* clientOf(to);

    same(before, yield* pictureOf(to, there));
    yield* answers(there, threadId, "ELSEWHERE");
    console.log("backup: another deployment has it all, and an agent answers");
  });

await Effect.runPromise(program.pipe(Effect.scoped));

process.exit(0);
