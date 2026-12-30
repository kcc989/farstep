import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Cloudflare Artifacts on this machine: bare Git repositories in a folder, behind Git's own HTTP
 * protocol, and the few calls of the binding that the server makes without a workspace. It is put
 * into Alchemy's package, as the model is into pi-ai (../stand-in.ts): `alchemy dev` has no
 * Artifacts of its own, and asks the cloud.
 */

const BINDING = `${import.meta.dirname}/../../node_modules/@alchemy.run/cloudflare/src/Artifacts/NamespaceBinding.ts`;
const BESIDE = BINDING.replace("NamespaceBinding.ts", "local-artifacts.js");
const RAW = "(env as Record<string, Artifacts>)[namespace.name]!";

interface Call {
  readonly namespace: string;
  readonly method: string;
  readonly args: ReadonlyArray<string>;
}

class Refused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const git = async (args: ReadonlyArray<string>) => {
  const child = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "ignore" });
  const text = await new Response(child.stdout).text();

  return (await child.exited) === 0 ? text : null;
};

/** Git's own CGI program answers a clone, a fetch and a push. */
const serve = async (folder: string, request: Request, url: URL) => {
  const body = new Uint8Array(await request.arrayBuffer());

  const child = Bun.spawn(["git", "http-backend"], {
    stdin: body,
    stdout: "pipe",
    stderr: "ignore",
    env: {
      PATH: process.env["PATH"],
      GIT_PROJECT_ROOT: folder,
      GIT_HTTP_EXPORT_ALL: "1",
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers.get("content-type") ?? "",
      CONTENT_LENGTH: String(body.length),
      REMOTE_USER: "local",
      GIT_COMMITTER_NAME: "Local",
      GIT_COMMITTER_EMAIL: "local@farstep.internal",
    },
  });

  const answer = Buffer.from(await new Response(child.stdout).arrayBuffer());
  const end = answer.indexOf("\r\n\r\n");
  const headers = new Headers();
  let status = 200;

  for (const line of answer.subarray(0, end).toString().split("\r\n")) {
    const [name = "", ...rest] = line.split(": ");

    if (name === "Status") status = Number.parseInt(rest.join(": "), 10);
    else if (name !== "") headers.set(name, rest.join(": "));
  }

  return new Response(answer.subarray(end + 4), { status, headers });
};

/** Starts it. `folder` is new and empty. Gives what stops it and puts the package back. */
export const putArtifacts = (folder: string) => {
  const at = (namespace: string, name: string) => join(folder, namespace, `${name}.git`);

  const answer = async ({ args, method, namespace }: Call, origin: string) => {
    const [name = "", other = "", third = ""] = args;
    const here = at(namespace, name);

    if (method === "list")
      return {
        repos: (await readdir(join(folder, namespace)).catch(() => []))
          .toSorted()
          .map((file) => ({ name: file.replace(/\.git$/, "") })),
      };

    if (method === "create") {
      if (existsSync(here)) throw new Refused("ALREADY_EXISTS", `${name} exists`);

      await mkdir(here, { recursive: true });
      await git(["init", "--quiet", "--bare", "--initial-branch=main", here]);
      await git(["-C", here, "config", "http.receivepack", "true"]);
      // The default branch can go in a push, as in Artifacts.
      await git(["-C", here, "config", "receive.denyDeleteCurrent", "ignore"]);
    } else if (!existsSync(here)) throw new Refused("NOT_FOUND", `${name} not found`);

    switch (method) {
      case "create":
      case "info": {
        const head = await git(["-C", here, "symbolic-ref", "--short", "HEAD"]);

        return {
          name,
          remote: `${origin}/${namespace}/${name}.git`,
          defaultBranch: head?.trim() ?? "main",
        };
      }

      case "delete":
        await rm(here, { recursive: true });

        return true;

      case "fork": {
        const copy = at(namespace, other);

        if (existsSync(copy)) throw new Refused("ALREADY_EXISTS", `${other} exists`);

        await git(["clone", "--quiet", "--bare", "--single-branch", here, copy]);
        await git(["-C", copy, "config", "http.receivepack", "true"]);

        return { name: other };
      }

      case "readFile":
        return git(["-C", here, "show", `${other}:${third}`]);

      case "readBlob":
        return git(["-C", here, "cat-file", "blob", other]);

      case "log": {
        const text = await git([
          "-C",
          here,
          "log",
          "-z",
          "-n",
          "100",
          "--format=%H%x1f%T%x1f%an%x1f%ae%x1f%at%x1f%B",
          other,
        ]);

        if (text === null) throw new Refused("NOT_FOUND", `${name} has no ${other}`);

        return text
          .split("\0")
          .filter((commit) => commit !== "")
          .map((commit) => {
            const [hash, treeHash, who, email, written, message] = commit.split("\u001f");

            return {
              hash,
              treeHash,
              message,
              author: { name: who, email },
              authoredAt: Number(written),
            };
          });
      }

      // A tree by its hash, or all files of a branch.
      case "readTree":
      case "readFiles": {
        const all = method === "readFiles" ? ["-r"] : [];
        const treeHash = await git(["-C", here, "rev-parse", `${other}^{tree}`]);
        const text = await git(["-C", here, "ls-tree", "-z", "-l", ...all, other]);

        if (text === null || treeHash === null) return null;

        const entries = text
          .split("\0")
          .filter((line) => line !== "")
          .map((line) => {
            const [about = "", path = ""] = line.split("\t");
            const [mode, type, hash, size] = about.split(/ +/);

            return { mode, type, hash, path, name: path.split("/").at(-1), size: Number(size) };
          });

        return method === "readTree"
          ? entries
          : { treeHash: treeHash.trim(), path: "", truncated: false, entries };
      }

      default:
        throw new Refused("INVALID_INPUT", `The local server has no ${method}.`);
    }
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const url = new URL(request.url);

      if (url.pathname !== "/call") return serve(folder, request, url);

      try {
        // SAFETY: only artifacts-client.js calls it.
        const call = (await request.json()) as Call;

        return Response.json({ value: await answer(call, url.origin) });
      } catch (error) {
        return Response.json({
          message: error instanceof Error ? error.message : String(error),
          code: error instanceof Refused ? error.code : "INTERNAL_ERROR",
        });
      }
    },
  });

  const before = `${BINDING}.before`;

  // A killed run left its own form, and the one before it beside it.
  if (existsSync(before)) renameSync(before, BINDING);

  const found = readFileSync(BINDING, "utf8");

  if (!found.includes(RAW)) throw new Error("Alchemy has another form: the Artifacts do not fit.");

  // Bun links an installed file to its cache, so the changed one is a new file.
  renameSync(BINDING, before);
  copyFileSync(`${import.meta.dirname}/artifacts-client.js`, BESIDE);
  writeFileSync(
    BINDING,
    `// @ts-ignore\nimport { localArtifacts } from "./local-artifacts.js";\n${found.replace(
      RAW,
      `localArtifacts("http://127.0.0.1:${server.port}", namespace.namespace) as never`,
    )}`,
  );

  return async () => {
    renameSync(before, BINDING);
    rmSync(BESIDE, { force: true });
    await server.stop(true);
  };
};
