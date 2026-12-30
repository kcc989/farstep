import type { Repository } from "@farstep/contract/Project";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as Prepare from "./Prepare.ts";
import * as ReadyWorkspace from "./ReadyWorkspace.ts";
import * as WorkTree from "./WorkTree.ts";

vi.setConfig({ testTimeout: 30_000 });

const HOUR = 60 * 60_000;

const REPOSITORIES: ReadonlyArray<Repository> = [
  { slug: "acme/app", defaultBranch: "main" },
  { slug: "notes", defaultBranch: "main", host: "farstep" },
];

const spec = (script = ""): ReadyWorkspace.Spec => ({
  projectId: "prj_1",
  space: null,
  repositories: REPOSITORIES,
  size: "standard-1",
  setup: { environmentId: null, script, inputs: "" },
});

/** A machine whose remotes are folders, and an `npm` that only writes down that it ran. */
const machine = () => {
  const root = mkdtempSync(join(tmpdir(), "ready-"));

  for (const dir of ["workspace", "state", "bin"]) mkdirSync(join(root, dir));

  const sh = (script: string) =>
    execFileSync(
      "sh",
      [
        "-c",
        script
          .replaceAll("/workspace", `${root}/workspace`)
          .replaceAll("/var/farstep", `${root}/state`)
          .replaceAll("/root/", `${root}/`),
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${root}/bin:${process.env["PATH"] ?? ""}`, HOME: root, ROOT: root },
      },
    );

  const at = (url: string, path: string) =>
    `git config --global --add url.${root}/${path}.insteadOf ${url}`;

  sh(
    [
      "git config --global user.name T; git config --global user.email t@t",
      "git config --global init.defaultBranch main",
      "git init -q seed; cd seed; echo node_modules > .gitignore; echo 1 > package-lock.json",
      "mkdir -p test/fixtures/x web; echo 1 > test/fixtures/x/package-lock.json; echo 1 > web/package-lock.json",
      // It fails after its work, which stays.
      `mkdir .farstep; echo 'mkdir -p node_modules; echo "$PWD" >> node_modules/built; exit 1' > .farstep/prebuild.sh`,
      "git add .; git commit -q -m first; cd ..",
      "for name in app notes copy; do git clone -q --bare seed $name.git; done",
      at("https://github.com/acme/", ""),
      at("http://code.farstep.internal/", ""),
      at("http://code.farstep.internal/fork/thr_1/notes.git", "copy.git"),
      `printf '#!/bin/sh\\necho "$PWD" >> "$ROOT/installs"; mkdir -p node_modules; touch node_modules/x junk\\n' > bin/npm; chmod +x bin/npm; touch installs`,
    ].join("\n"),
  );

  /** A commit on the default branch of the app. */
  const land = (file: string) =>
    sh(
      `rm -rf w; git clone -q app.git w; cd w; date +%N > ${file}; git add .; git commit -q -m ${file}; git push -q origin HEAD:main`,
    );

  const installs = () =>
    sh('sort "$ROOT/installs"; : > "$ROOT/installs"')
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.replace(/^.*\/workspace\//, ""));

  return { sh, land, installs };
};

/** What a thread runs in a workspace that started from the ready one. */
const thread = (script = "") => {
  const [first, ...others] = WorkTree.placesOf(REPOSITORIES);
  const worker = { threadId: "thr_1", branch: "farstep/x", baseBranch: null, baseThread: null };

  if (first === undefined) return "";

  return Prepare.forWorker(
    first,
    others,
    worker,
    ["notes"],
    ReadyWorkspace.catchUp([first, ...others], spec(script).setup),
  );
};

it("installs once, and a thread that starts from it has the newest code", () => {
  const { sh, land, installs } = machine();

  sh(ReadyWorkspace.build(spec()) ?? "");

  // Also a lockfile in a folder, but not the one of a test.
  expect(installs()).toEqual(["app", "app/web", "notes", "notes/web"]);
  expect(sh("git -C /workspace/app status --porcelain; ls /workspace/app")).not.toContain("junk");

  land("new-code");

  expect(sh(thread())).not.toContain(ReadyWorkspace.CHANGED);
  expect(installs()).toEqual([]);
  // Built ahead in both, and not again by the thread.
  expect(sh("cat /workspace/*/node_modules/built | wc -l").trim()).toBe("2");

  expect(sh("cd /workspace/app; ls new-code node_modules; git branch --show-current")).toContain(
    "farstep/x",
  );
  expect(sh("cd /workspace/app; git rev-parse main origin/main | uniq | wc -l").trim()).toBe("1");
  expect(sh("cd /workspace/notes; git remote; git branch --show-current")).toBe(
    "base\norigin\nfarstep/x\n",
  );
});

it("goes on with the branch of a thread that lost its own save", () => {
  const { sh } = machine();

  sh(
    "git clone -q copy.git w; cd w; git checkout -q -b farstep/x; echo mine > mine; git add .; git commit -q -m mine; git push -q origin farstep/x",
  );
  sh(ReadyWorkspace.build(spec()) ?? "");
  sh(thread());

  expect(sh("cat /workspace/notes/mine")).toBe("mine\n");
});

it("sets up again only when a lockfile changed", () => {
  const { sh, land, installs } = machine();
  const script = 'npm install; echo "setup" >> "$ROOT/setups"';

  sh(ReadyWorkspace.build(spec(script)) ?? "");
  expect(installs()).toEqual(["app"]);

  sh(thread(script));
  expect(installs()).toEqual([]);

  land("package-lock.json");

  expect(sh(thread(script))).toContain(ReadyWorkspace.CHANGED);
  expect(installs()).toEqual(["app"]);
});

it("gives the verifier the newest code of its one repository, with what is installed", () => {
  const { sh, land, installs } = machine();
  const places = WorkTree.placesOf(REPOSITORIES);

  const start = (repository: Repository) =>
    WorkTree.placesOf([repository]).flatMap((place) => [
      ReadyWorkspace.keepOnly(spec(), place),
      ...ReadyWorkspace.forReviewer(place),
      ...ReadyWorkspace.catchUp(places, spec().setup),
    ]);

  for (const repository of REPOSITORIES) {
    expect(ReadyWorkspace.holds(REPOSITORIES, repository)).toBe(true);
    sh("rm -rf /workspace/*");
    sh(ReadyWorkspace.build(spec()) ?? "");
    installs();
    land(`new-for-${repository.slug.replace("/", "-")}`);

    expect(sh(start(repository).join("\n"))).not.toContain(ReadyWorkspace.CHANGED);
    expect(installs()).toEqual([]);

    const [name = ""] = sh("ls /workspace").trim().split("\n");

    expect(repository.slug.endsWith(name)).toBe(true);
    expect(
      sh(`cd /workspace/${name}; ls -d node_modules; git remote; git status --porcelain`),
    ).toBe("node_modules\norigin\n");
    expect(sh(`cd /workspace/${name}; git rev-parse HEAD origin/main | uniq | wc -l`).trim()).toBe(
      "1",
    );
  }

  // Its folder has another name there: the verifier clones it.
  expect(
    ReadyWorkspace.holds(
      [
        { slug: "acme/app", defaultBranch: "main" },
        { slug: "other/app", defaultBranch: "main" },
      ],
      { slug: "other/app", defaultBranch: "main" },
    ),
  ).toBe(false);
});

it("uses a save for its own project setup, image and time", () => {
  const key = ReadyWorkspace.keyOf(spec());

  const saved = { key, snapshot: { id: "s", image: "one", bytes: 1, at: 0 } };

  const look = (hours: number, image = "one", wanted = key) =>
    ReadyWorkspace.look(saved, wanted, image, hours * HOUR);

  expect(look(1)).toEqual({ usable: true, renew: false });
  expect(look(25)).toEqual({ usable: true, renew: true });
  expect(look(49)).toEqual({ usable: false, renew: true });
  expect(look(1, "two")).toEqual({ usable: false, renew: true });
  expect(look(1, "one", ReadyWorkspace.keyOf(spec("make")))).toEqual({
    usable: false,
    renew: true,
  });
  expect(ReadyWorkspace.mayBuild({ key, at: 0 }, key, HOUR / 2)).toBe(false);
  expect(ReadyWorkspace.mayBuild({ key, at: 0 }, key, HOUR)).toBe(true);
});

it("marks a workspace whose setup failed, so its work is saved, and none without its code", () => {
  const worker = { threadId: "thr_1", branch: "farstep/x", baseBranch: null, baseThread: null };
  const { sh } = machine();
  const marked = () => sh(`test -f ${Prepare.READY_FILE} && echo yes || echo no`).trim();

  const prepare = (slug: string) => {
    const [first] = WorkTree.placesOf([{ slug, defaultBranch: "main" }]);

    if (first === undefined) throw new Error("no place");

    return () => sh(Prepare.forWorker(first, [], worker, [], ["exit 3"]));
  };

  expect(prepare("acme/missing")).toThrow("Command failed");
  expect(marked()).toBe("no");
  expect(prepare("acme/app")).toThrow("Command failed");
  expect(marked()).toBe("yes");
});

it("names each repository that is missing, and stops only without the first one", () => {
  const { sh } = machine();
  const worker = { threadId: "thr_1", branch: "farstep/x", baseBranch: null, baseThread: null };

  const gone = ["a", "b", "c", "d"].map((name) => ({
    slug: `acme/${name}`,
    defaultBranch: "main",
  }));

  const [app, notes] = REPOSITORIES;

  const start = (repositories: ReadonlyArray<Repository | undefined>) => {
    const [first, ...others] = WorkTree.placesOf(repositories.flatMap((repo) => repo ?? []));

    if (first === undefined) throw new Error("no place");

    // What the script said before it failed, and how it ended.
    return sh(
      `exec 2>/dev/null; ( ${Prepare.forWorker(first, others, worker, [], ["pwd"])}\n) || echo "exit $?"`,
    )
      .trim()
      .split("\n");
  };

  const missing = gone.map(({ slug }) => `${Prepare.NOT_READY}${slug}`);
  const branch = () => sh("git -C /workspace/notes branch --show-current").trim();

  // More than run at once, with one that is there at the end.
  const said = start([app, ...gone, notes]);

  expect(said.slice(0, -1)).toEqual(missing);
  expect(said.at(-1)).toMatch(/\/workspace\/app$/);
  expect(branch()).toBe("farstep/x");

  sh("rm -rf /workspace/app /workspace/notes");
  expect(start([...gone, notes])).toEqual([...missing.slice(1), "exit 1"]);
  // The others are there all the same.
  expect(branch()).toBe("farstep/x");
});
