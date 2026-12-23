import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { problemOf, uploadScript } from "./Share.ts";

/** Run the script with the project files host at `port`. */
const run = (script: string, port: number) =>
  new Promise<{ exitCode: number; output: string }>((resolve) => {
    const child = spawn("sh", [
      "-c",
      script.replaceAll(/http:\/\/[^/]+/g, `http://127.0.0.1:${port}`),
    ]);

    let output = "";

    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("close", (code) => resolve({ exitCode: code ?? 1, output }));
  });

it("uploads a file with a strange name, and says why one was not stored", async () => {
  const folder = mkdtempSync(join(tmpdir(), "share-"));
  const path = join(folder, "it's a page.png");
  const seen: Array<string> = [];

  writeFileSync(path, "picture");
  writeFileSync(join(folder, "empty.png"), "");

  const server = createServer((request, response) => {
    let body = "";

    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      seen.push(
        `${request.method} ${request.url} ${request.headers["content-type"]} ${request.headers["content-length"]} ${body}`,
      );
      response.statusCode = request.url?.includes("full") === true ? 400 : 201;
      response.end("Project storage is full.");
    });
  });

  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      resolve(address === null || address instanceof Object === false ? 0 : address.port);
    });
  });

  const send = async (from: string, to: string) => {
    const out = await run(uploadScript(from, to), port);

    return out.exitCode === 0 ? null : problemOf(from, out);
  };

  expect(await send(path, "attachments/t/1-it's a page.png")).toBeNull();
  expect(seen).toEqual(["PUT /files/attachments/t/1-it's%20a%20page.png image/png 7 picture"]);
  expect(await send(path, "attachments/t/full.png")).toContain("Project storage is full.");
  expect(await send(join(folder, "none.png"), "x")).toContain("does not exist");
  expect(await send(join(folder, "empty.png"), "x")).toContain("is empty");

  server.close();
});
