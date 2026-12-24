import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./Auth.ts";
import * as CodeFiles from "./CodeFiles.ts";
import * as Tar from "./Tar.ts";
import { readScript, readText } from "./WorkspaceTools.ts";

const memorySql = (): SqlLike => {
  const db = new DatabaseSync(":memory:");

  return {
    exec: (query, ...bindings) => {
      const params = bindings.map((value) =>
        value instanceof ArrayBuffer ? new Uint8Array(value) : value,
      );

      // SAFETY: node:sqlite returns the same scalar kinds SqlStorage does.
      const rows = db.prepare(query).all(...params) as Array<Record<string, SqlStorageValue>>;

      return { toArray: () => rows, rowsWritten: 0 };
    },
  };
};

const encoder = new TextEncoder();

const hashOf = (text: string) =>
  createHash("sha1")
    .update(`blob ${encoder.encode(text).length}\0${text}`)
    .digest("hex");

/** A repository with these files. `left` are not in its archive, and `asked` is what was read. */
const repository = (
  files: Readonly<Record<string, string>>,
  { links = [], left = [] }: { links?: ReadonlyArray<string>; left?: ReadonlyArray<string> } = {},
) => {
  const asked: Array<string> = [];
  const texts = new Map(Object.values(files).map((text) => [hashOf(text), encoder.encode(text)]));

  const root: CodeFiles.Root<never> = {
    slug: "acme/app",
    dir: "app",
    source: {
      tree: Effect.succeed({
        hash: hashOf(JSON.stringify(files)),
        files: Object.entries(files).map(([path, text]) => ({
          path,
          hash: hashOf(text),
          size: encoder.encode(text).length,
          link: links.includes(path),
        })),
      }),
      atOnce: 500,
      archive: () =>
        Effect.sync(() => {
          asked.push("archive");

          return new ReadableStream<Uint8Array>({
            start: (controller) => {
              for (const [path, text] of Object.entries(files)) {
                if (left.includes(path)) continue;

                const bytes = encoder.encode(text);

                // In odd parts, as from a network.
                const whole = new Uint8Array([
                  ...Tar.header(bytes.length),
                  ...bytes,
                  ...Tar.filler(bytes.length),
                ]);

                controller.enqueue(whole.subarray(0, 700));

                if (whole.length > 700) controller.enqueue(whole.subarray(700));
              }

              controller.enqueue(new Uint8Array(1024));
              controller.close();
            },
          });
        }),
      blob: (hash) =>
        Effect.sync(() => {
          asked.push(hash);

          return texts.get(hash) ?? new Uint8Array(0);
        }),
    },
  };

  return { root, asked };
};

const app = {
  "README.md": "# App\n",
  "src/main.ts": 'import { run } from "./run.ts";\n\nrun();\n',
  "src/lib/run.ts": "export const run = () => {};\nexport const running = false;\n",
  "logo.bin": "\0\u0001run",
  current: "src/lib",
  "node_modules/x/index.js": "run();\n",
};

const opened = async (files: Readonly<Record<string, string>>, links: ReadonlyArray<string>) => {
  const code = CodeFiles.make(memorySql());
  const { root } = repository(files, { links });

  await Effect.runPromise(code.sync(root));

  return code.reader([root]);
};

const textOf = async (said: Effect.Effect<CodeFiles.Said, CodeFiles.Unfit>) =>
  (await Effect.runPromise(said)).text;

describe("CodeFiles", () => {
  it("lists, reads and searches a repository, also through a symbolic link", async () => {
    const code = await opened(app, ["current"]);

    expect(await textOf(code.glob("*.ts", "/workspace/app"))).toBe(
      "/workspace/app/src/lib/run.ts\n/workspace/app/src/main.ts",
    );
    expect(await textOf(code.grep("\\<run\\>", "/workspace", "*.ts"))).toBe(
      [
        "/workspace/app/src/lib/run.ts:1:export const run = () => {};",
        '/workspace/app/src/main.ts:1:import { run } from "./run.ts";',
        "/workspace/app/src/main.ts:3:run();",
      ].join("\n"),
    );
    expect(await textOf(code.read("/workspace/app/current/run.ts", 2))).toContain(
      "     2\texport const running = false;",
    );
    expect(await textOf(code.read("app/src"))).toBe("app/src is a folder:\nlib/\nmain.ts");
    expect(await Effect.runPromise(code.read("/workspace/app/no.ts"))).toEqual({
      text: "There is no file /workspace/app/no.ts.",
      failed: true,
    });
    expect((await Effect.runPromise(code.read("/workspace/app/logo.bin"))).failed).toBe(true);
    expect((await Effect.runPromise(code.grep("(a)\\1", "/workspace"))).failed).toBe(true);
  });

  it("gets a new repository as one archive, then only what changed", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [`f${index}.txt`, `file ${index}\n`.repeat(100)]),
    );

    const code = CodeFiles.make(memorySql());
    const first = repository(many, { left: ["f7.txt"] });

    await Effect.runPromise(code.sync(first.root));
    expect(first.asked).toEqual(["archive", hashOf("file 7\n".repeat(100))]);

    const second = repository({ ...many, "f3.txt": "new\n" });

    await Effect.runPromise(code.sync(second.root));
    expect(second.asked).toEqual([hashOf("new\n")]);
    expect(await textOf(code.reader([second.root]).grep("^new$", "/workspace"))).toBe(
      "/workspace/app/f3.txt:1:new",
    );

    code.tidy([]);
    expect(await textOf(code.reader([second.root]).glob("**/*", "/workspace"))).toBe("No match.");
  });

  it("says which large files a search left out, and leaves a too large repository", async () => {
    const code = await opened({ "big.json": "x".repeat(CodeFiles.FILE_LIMIT + 1) }, []);

    expect(await textOf(code.grep("x", "/workspace"))).toContain("/workspace/app/big.json");

    const { root } = repository(app);

    const huge: CodeFiles.Root<never> = {
      ...root,
      source: {
        ...root.source,
        tree: Effect.succeed({
          hash: "a",
          files: Array.from({ length: 200 }, (_, index) => ({
            path: `f${index}`,
            hash: `${index}`,
            size: CodeFiles.FILE_LIMIT,
            link: false,
          })),
        }),
      },
    };

    const failure = await Effect.runPromise(Effect.flip(CodeFiles.make(memorySql()).sync(huge)));

    expect(failure.message).toContain("too large");
  });

  it("knows which repositories a path needs", () => {
    const all = [{ dir: "app" }, { dir: "api" }];

    expect(CodeFiles.rootsFor(all, "/workspace")).toEqual(all);
    expect(CodeFiles.rootsFor(all, "app/src")).toEqual([{ dir: "app" }]);
    expect(CodeFiles.rootsFor(all, "/workspace/app/../../root/x")).toBeNull();
  });

  it("shows a file as the workspace does", () => {
    const path = join(mkdtempSync(join(tmpdir(), "code-")), "a.txt");
    const text = `${"y".repeat(2500)}\n${Array.from({ length: 3000 }, (_, index) => `line ${index} é`).join("\n")}\n`;

    writeFileSync(path, text);

    for (const [offset, limit] of [
      [1, 5],
      [1, undefined],
      [2990, 50],
      [9000, 5],
    ] as const)
      expect(readText(text, offset, limit)).toBe(
        spawnSync("sh", ["-c", readScript(path, offset, limit)], { encoding: "utf8" }).stdout,
      );
  });
});
