import { describe, expect, it } from "vitest";
import { codeForkStore } from "@farstep/contract/Project";
import * as CodeRepo from "./CodeRepo.ts";

const encoder = new TextEncoder();
const A = "a".repeat(40);
const B = "b".repeat(40);

const pkt = (text: string) => `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;

const push = (...refs: ReadonlyArray<string>) =>
  encoder.encode(
    `${refs.map((ref, index) => pkt(`${A} ${B} ${ref}${index === 0 ? "\0report-status" : ""}\n`)).join("")}0000PACK`,
  );

describe("CodeRepo", () => {
  it("lets an agent push its own branch but not the default branch", () => {
    const own = CodeRepo.receiveCommands(push("refs/heads/thread/fix"));

    expect(own.updates.map((update) => update.ref)).toEqual(["refs/heads/thread/fix"]);
    expect(CodeRepo.pushProblem(own, "main")).toBeNull();

    const both = CodeRepo.receiveCommands(push("refs/heads/thread/fix", "refs/heads/main"));

    expect(CodeRepo.pushProblem(both, "main")).toContain("main");
  });

  it("refuses a push whose commands it cannot read to the end", () => {
    const cut = push("refs/heads/thread/fix").subarray(0, 60);

    expect(CodeRepo.pushProblem(CodeRepo.receiveCommands(cut), "main")).not.toBeNull();
    expect(
      CodeRepo.pushProblem(CodeRepo.receiveCommands(encoder.encode("0000")), "main"),
    ).toBeNull();
  });

  it("names the repository and service of a git request", () => {
    expect(
      CodeRepo.route(
        new URL("http://code.farstep.internal/app.git/info/refs?service=git-receive-pack"),
      ),
    ).toEqual({ name: "app", fork: null, path: "info/refs", write: true });
    expect(CodeRepo.route(new URL("http://code.farstep.internal/app.git/git-upload-pack"))).toEqual(
      { name: "app", fork: null, path: "git-upload-pack", write: false },
    );
    expect(CodeRepo.route(new URL("http://code.farstep.internal/app.git/HEAD"))).toBeNull();
  });

  it("lets a chat only read files outside a workspace", () => {
    const tree = new URL(CodeRepo.treeRemote("app"));

    expect(CodeRepo.readRoute("GET", tree)).toEqual({ name: "app", part: "tree" });
    expect(CodeRepo.readRoute("DELETE", tree)).toBeNull();
    expect(CodeRepo.readRoute("GET", new URL(CodeRepo.filesRemote("app")))).toBeNull();
    // Not a git request: git never gets here.
    expect(CodeRepo.route(tree)).toBeNull();
  });

  it("names a thread's own copy of a repository", () => {
    expect(
      CodeRepo.route(
        new URL("http://code.farstep.internal/fork/thr_12ab/app.git/git-receive-pack"),
      ),
    ).toEqual({ name: "app", fork: "thr_12ab", path: "git-receive-pack", write: true });
    // The copy as a whole, for its removal after a merge.
    expect(CodeRepo.route(new URL("http://code.farstep.internal/fork/thr_12ab/app.git"))).toEqual({
      name: "app",
      fork: "thr_12ab",
      path: "",
      write: true,
    });
    expect(CodeRepo.route(new URL("http://code.farstep.internal/app.git"))).toBeNull();
    expect(codeForkStore("team-app", "thr_12AB")).toBe("team-app--thr-12ab");
  });

  it("reads a large push's commands and keeps every byte", async () => {
    const bytes = push("refs/heads/thread/fix");
    const stream = new Response(bytes).body;
    const peeked = await CodeRepo.peekPush(stream, null);
    const back = new Uint8Array(await new Response(peeked.body).arrayBuffer());

    expect(peeked.parsed.complete).toBe(true);
    expect(back).toEqual(bytes);
  });
});
