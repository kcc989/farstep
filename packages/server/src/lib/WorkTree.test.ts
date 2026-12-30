import type { Repository } from "@farstep/contract/Project";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as WorkTree from "./WorkTree.ts";

// These run real git many times, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const place = (repo: Repository, first = false): WorkTree.Place => ({
  repo,
  dir: repo.slug.split("/").at(-1) ?? "",
  first,
});

const APP = place({ slug: "acme/app", defaultBranch: "main" }, true);
const DOCS = place({ slug: "acme/docs", defaultBranch: "old-name" });
const NOTES = place({ slug: "notes", defaultBranch: "main", host: "farstep" });

const WORKER = { threadId: "thr_1", branch: "farstep/x", baseBranch: null, baseThread: null };

/** A workspace whose remotes are folders. Each repository has one commit on `main`. */
const workspace = () => {
  const root = mkdtempSync(join(tmpdir(), "work-"));

  mkdirSync(join(root, "workspace"));

  const git = (url: string, path: string) =>
    `git config --global --add url.${root}/${path}.insteadOf ${url}`;

  const sh = (script: string) =>
    execFileSync("sh", ["-c", script.replaceAll("/workspace/", `${root}/workspace/`)], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env["PATH"] ?? "", HOME: root },
    });

  sh(
    [
      "git config --global user.name T; git config --global user.email t@t",
      "git config --global init.defaultBranch main",
      "git init -q seed; cd seed; echo a > a; git add .; git commit -q -m first; cd ..",
      "for name in app docs notes copy; do git clone -q --bare seed $name.git; done",
      git("https://github.com/acme/", ""),
      git("http://code.farstep.internal/", ""),
      git("http://code.farstep.internal/fork/thr_1/notes.git", "copy.git"),
    ].join("\n"),
  );

  const ship = (at: WorkTree.Place) => {
    const found = sh(WorkTree.commit(at, WORKER.branch, "Add x"));

    return found.trim() === "work"
      ? WorkTree.workOf(at.repo, WORKER.branch, sh(WorkTree.push(at, WORKER.branch)))
      : null;
  };

  return { sh, ship };
};

it("ships each repository that has work, and leaves the others alone", () => {
  const { sh, ship } = workspace();

  sh(WorkTree.checkout(APP, WORKER, false));
  sh(WorkTree.checkout(DOCS, WORKER, false));
  sh(WorkTree.checkout(NOTES, WORKER, false));

  expect(ship(APP)).toBeNull();
  expect(ship(DOCS)).toBeNull();
  expect(ship(NOTES)).toBeNull();
  expect(sh("git -C app.git branch; git -C copy.git branch")).not.toContain("farstep/x");

  // One is committed, one is not, and the saved default branch of the docs does not exist.
  sh("cd /workspace/docs && echo b > b && git add . && git commit -q -m two");
  // A title that looks like a line of the answer is no failed push.
  sh("cd /workspace/notes && git commit -q --allow-empty -m push:no && printf 'c\\nd\\n' > c");

  expect(ship(APP)).toBeNull();
  expect(ship(DOCS)).toMatchObject({
    problem: null,
    change: { repository: "acme/docs", base: "main", commits: 1, files: 1, insertions: 1 },
  });

  const notes = ship(NOTES);

  expect(notes).toMatchObject({
    problem: null,
    change: { base: "main", commits: 2, insertions: 2, baseState: "current" },
    commits: [{ title: "push:no" }, { title: "WIP: Add x", sha: notes?.change.head }],
  });
  expect(notes?.patch).toContain("+++ b/c");
  // It went to the thread's copy, not to the repository.
  expect(sh("git -C copy.git log -1 --format=%s farstep/x").trim()).toBe("WIP: Add x");
  expect(sh("git -C notes.git branch")).not.toContain("farstep/x");

  // A new workspace goes on from what was pushed.
  sh("rm -rf /workspace/docs /workspace/notes");
  sh(WorkTree.checkout(DOCS, WORKER, false));
  sh(WorkTree.checkout(NOTES, WORKER, true));
  expect(sh("cat /workspace/docs/b /workspace/notes/c")).toBe("b\nc\nd\n");
});

it("names each repository that is missing, and stops only without the first one", () => {
  const { sh } = workspace();

  const gone = ["a", "b", "c", "d"].map((name) =>
    place({ slug: `acme/${name}`, defaultBranch: "main" }),
  );

  const start = (first: WorkTree.Place, others: ReadonlyArray<WorkTree.Place>) =>
    sh(
      [
        "set -e; exec 2>/dev/null",
        // What the script said before it failed, and how it ended.
        `( ${WorkTree.checkoutAll(first, others, WORKER, []).join("\n")}\npwd ) || echo "exit $?"`,
      ].join("\n"),
    )
      .trim()
      .split("\n");

  const missing = gone.map(({ repo }) => `${WorkTree.NOT_READY}${repo.slug}`);

  // More than run at once, with one that is there at the end.
  const said = start(APP, [...gone, DOCS]);

  expect(said.slice(0, -1)).toEqual(missing);
  expect(said.at(-1)).toMatch(/\/workspace\/app$/);
  expect(sh("git -C /workspace/docs branch --show-current").trim()).toBe(WORKER.branch);

  sh("rm -rf /workspace/app /workspace/docs");
  expect(start(gone[0] ?? APP, [...gone.slice(1), DOCS])).toEqual([...missing.slice(1), "exit 1"]);
  // The others are there all the same.
  expect(sh("git -C /workspace/docs branch --show-current").trim()).toBe(WORKER.branch);
});

it("does not ship a branch that the agent only looked at", () => {
  const { sh, ship } = workspace();

  sh(WorkTree.checkout(DOCS, WORKER, false));
  sh(
    "cd /workspace/docs && git checkout -q -b theirs && echo b > b && git add . && git commit -q -m two",
  );

  expect(ship(DOCS)).toBeNull();
});

it("gives two repositories of one name their own folders", () => {
  const repos = ["acme/web", "other/web"].map((slug) => ({ slug, defaultBranch: "main" }));

  expect(WorkTree.placesOf(repos).map((item) => item.dir)).toEqual(["web", "other-web"]);
});

it.each([APP, NOTES])("takes the newest base into a change, or says why not", (at) => {
  const { sh, ship } = workspace();
  const into = `cd /workspace/${at.dir}`;
  const store = `${at.repo.slug.split("/").at(-1) ?? ""}.git`;

  const onMain = (file: string, text: string) =>
    sh(
      `rm -rf main; git clone -q ${store} main; cd main; echo ${text} > ${file}; git add .; git commit -q -m base; git push -q origin main`,
    );

  sh(WorkTree.checkout(at, WORKER, true));
  sh(`${into}; echo x > x`);

  const head = ship(at)?.change.head ?? "";

  const follow = (commit: string) =>
    WorkTree.caughtUp(sh(WorkTree.catchUp(at, WORKER.branch, commit)));

  expect(follow("0".repeat(40))).toBe("moved");
  expect(follow(head)).toBe("current");

  onMain("b", "b");
  expect(follow(head)).toBe("updated");

  const next = WorkTree.workOf(at.repo, WORKER.branch, sh(WorkTree.push(at, WORKER.branch)));

  expect(next).toMatchObject({ problem: null, change: { files: 1, insertions: 1 } });

  onMain("x", "other");
  expect(follow(next?.change.head ?? "")).toBe("conflict");
  expect(sh(`${into}; git status --porcelain; git rev-parse HEAD`).trim()).toBe(next?.change.head);
});

it("goes back to the files before a message, and keeps newer work of others", () => {
  const { sh, ship } = workspace();
  const at = (script: string) => sh(`cd /workspace/app && ${script}`).trim();
  const mark = () => WorkTree.markOf(sh(WorkTree.mark(APP, WORKER.branch))) ?? "";
  const back = (to: string) => WorkTree.wentBack(sh(WorkTree.goBack(APP, WORKER.branch, to)));

  sh(WorkTree.checkout(APP, WORKER, false));

  expect(mark()).toBe(WorkTree.NO_WORK);

  // One file is committed and one is not: both are the thread's work.
  at("echo one > one && git add . && git commit -q -m one && echo loose > loose");

  const second = mark();

  expect(at("git status --porcelain")).toBe("?? loose");

  at("echo two > two && echo changed > one && rm loose");
  sh(
    "git clone -q app.git other; cd other; echo theirs > theirs; git add .; git commit -q -m theirs; git push -q origin main",
  );
  at("git add -A; git commit -q -m two; git fetch -q origin; git merge -q --no-edit origin/main");

  const patch = sh(WorkTree.since(APP, WORKER.branch, second));

  expect(patch).toContain("b/two");
  expect(patch).not.toContain("theirs");

  expect(back(second)).toBe("done");
  expect(at("ls; cat one")).toBe("a\nloose\none\ntheirs\none");
  expect(back(second)).toBe("same");
  expect(ship(APP)).toMatchObject({ problem: null, change: { files: 2 } });

  expect(back(WorkTree.NO_WORK)).toBe("done");
  expect(at("ls")).toBe("a\ntheirs");
  expect(ship(APP)).toMatchObject({ problem: null, change: { files: 0 } });
  expect(back("0123456789012345678901234567890123456789")).toBe("failed");
});
