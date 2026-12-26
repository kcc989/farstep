/**
 * Builds the container images of a deployment in the Cloudflare account itself,
 * so the machine that deploys needs no Docker. `bun run setup` uses it:
 *
 * 1. Look in the account's registry. When both images are there, stop.
 * 2. Upload a temporary Worker with one container on Cloudflare's own Debian
 *    image (packages/server/src/builder/worker.ts).
 * 3. In it, build the workspace image and copy the sandbox image to the
 *    account's registry (scripts/cloud-build/build.sh).
 * 4. Remove the temporary Worker and its container, also after an error or Ctrl+C.
 *
 * The deploy then gets the finished images by digest (WORKSPACE_IMAGE and
 * SANDBOX_IMAGE in packages/server/src/lib/DeployConfig.ts).
 *
 * As a command, for CI: `bun scripts/cloud-build.ts --stage <name>` reads
 * CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and FARSTEP_NAME, and prints the
 * two settings as NAME=value lines.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  type Api,
  api,
  type BuildFile,
  type BuildRequest,
  type BuildStatus,
  callBuilder,
  createBuilder,
  pause,
  type Place,
  removeBuilder,
  until,
} from "../packages/server/src/lib/Builder.ts";
import { RESOURCE_PREFIX, SANDBOX_SOURCE } from "../packages/server/src/lib/DeployConfig.ts";
import { REGISTRY, published } from "./cloud-build/registry.ts";

const CONTEXT = join(import.meta.dirname, "../packages/server/workspace/image");
const PARTS = join(import.meta.dirname, "cloud-build");
const WORKER = join(import.meta.dirname, "../packages/server/src/builder/worker.ts");

export interface Images {
  readonly workspace: string;
  readonly sandbox: string;
}

export interface Target {
  readonly token: string;
  readonly accountId: string;
  readonly stage: string;
  readonly say: (text: string) => void;
  /**
   * Looks in the registry for a test that has no token (scripts/test-guard). It can use finished
   * images and make none: whoever can push one can replace those of production.
   */
  readonly find?: (
    workspaceTag: string,
    sandboxTag: string,
  ) => Promise<readonly [string | undefined, string | undefined]>;
}

/** The files of an image's build context, in a fixed order. */
export const contextFiles = (root: string): ReadonlyArray<BuildFile> =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted()
    .map((file) => ({
      path: relative(root, file),
      mode: (statSync(file).mode & 0o100) === 0 ? 0o644 : 0o755,
      content: readFileSync(file).toString("base64"),
    }));

/** Names an image by what goes into it: equal files give the same tag, so an update can skip the build. */
export const contextTag = (files: ReadonlyArray<BuildFile>) =>
  createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);

/** A short-lived sign-in to the account's registry, as the value of a Basic header. */
const registryAuth = async ({ call }: Api, permissions: ReadonlyArray<"pull" | "push">) => {
  const credentials = await call<{ username?: string; password: string }>(
    "POST",
    `/containers/registries/${REGISTRY}/credentials`,
    { expiration_minutes: 60, permissions },
  );

  return Buffer.from(`${credentials.username ?? "v1"}:${credentials.password}`).toString("base64");
};

/** Runs the build to its end. A lost container starts the build again, once. */
const runBuild = async (target: Target, builder: Place, request: BuildRequest) => {
  const end = Date.now() + 30 * 60_000;

  for (let attempt = 1; attempt <= 2; attempt++) {
    // A new address can take some minutes to answer, and a first container start fails now and then.
    await until(5 * 60_000, () => callBuilder(builder, "/start", request));

    for (let shown = 0; ; await pause(4000)) {
      const status = await until(60_000, () => callBuilder<BuildStatus>(builder, "/status"));

      for (; shown < status.steps.length; shown++) target.say(`${status.steps[shown]}...`);

      if (status.exitCode === 0) return;

      if (status.exitCode !== null)
        throw new Error(`The image build failed:\n${status.tail.trim()}`);

      if (!status.started) break;

      if (Date.now() > end) throw new Error("The image build took more than 30 minutes.");
    }

    if (attempt === 1) target.say("Cloudflare stopped the build container. Starting again...");
  }

  throw new Error("Cloudflare stopped the build container two times. Try again later.");
};

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const ref = ([repo, tag]: readonly [string, string]) => `${REGISTRY}/${repo}:${tag}`;

/** Makes sure that both images are in the account's registry. */
export const buildImages = async (target: Target): Promise<Images> => {
  const cloudflare = api(target);
  const files = contextFiles(CONTEXT);
  const repository = (image: string) => `${target.accountId}/${RESOURCE_PREFIX}-${image}`;
  const workspace = [repository("workspace"), contextTag(files)] as const;
  const sandbox = [repository("sandbox"), SANDBOX_SOURCE.split(":").at(-1) ?? "latest"] as const;

  const look = async () => {
    if (target.find !== undefined) return target.find(workspace[1], sandbox[1]);

    const auth = await registryAuth(cloudflare, ["pull"]);

    return Promise.all([published(auth, ...workspace), published(auth, ...sandbox)]);
  };

  const before = await look();

  if (before[0] !== undefined && before[1] !== undefined) {
    target.say("The images are in your account already.");

    return { workspace: before[0], sandbox: before[1] };
  }

  if (target.find !== undefined)
    throw new Error(
      "The workspace image of this change is not in the account, and a test cannot make it. Start a test deployment on main after the merge, or from a machine with a token (docs/test-deployments.md).",
    );

  // With `-temp`, it is a name that a deploy step cannot touch (lib/VaultGuard.ts).
  const name = `${RESOURCE_PREFIX}-image-builder-${target.stage.toLowerCase()}-temp`;

  // One removal at a time, whoever asks first: the end of the build or Ctrl+C.
  let removal: Promise<void> | undefined;

  const removeOrTell = async () => {
    try {
      await until(60_000, () => removeBuilder(cloudflare, name));
    } catch (error) {
      target.say(`Could not remove the temporary Worker "${name}": ${String(error)}`);
      target.say("Delete it in the Cloudflare dashboard, or run this again.");
    }
  };

  const clean = () => (removal ??= removeOrTell());

  const stop = () => {
    target.say("Stopping. Removing the temporary builder...");
    void clean().finally(() => process.exit(130));
  };

  for (const signal of SIGNALS) process.on(signal, stop);

  try {
    // One can be left from a run that was killed.
    await removeBuilder(cloudflare, name);
    target.say("Starting a temporary container in your account...");

    const builder = await createBuilder(
      cloudflare,
      name,
      new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(
        readFileSync(WORKER, "utf8"),
      ),
    );

    const auth = await registryAuth(cloudflare, ["pull", "push"]);

    await runBuild(target, builder, {
      files: [
        ...files.map((file) => ({ ...file, path: `/build/context/${file.path}` })),
        {
          path: "/build/build.sh",
          mode: 0o755,
          content: readFileSync(join(PARTS, "build.sh")).toString("base64"),
        },
        {
          path: "/build/auth.json",
          mode: 0o600,
          content: Buffer.from(JSON.stringify({ auths: { [REGISTRY]: { auth } } })).toString(
            "base64",
          ),
        },
      ],
      env: {
        WORKSPACE_REF: before[0] === undefined ? ref(workspace) : "",
        SANDBOX_REF: before[1] === undefined ? ref(sandbox) : "",
        SANDBOX_SOURCE,
      },
    });
    await callBuilder(builder, "/stop").catch(() => undefined);
  } finally {
    await clean();

    for (const signal of SIGNALS) process.off(signal, stop);
  }

  const after = await look();

  if (after[0] === undefined || after[1] === undefined)
    throw new Error("The build ended, but the registry does not have the images.");

  return { workspace: after[0], sandbox: after[1] };
};

if (import.meta.main) {
  const index = process.argv.indexOf("--stage");

  const images = await buildImages({
    token: process.env["CLOUDFLARE_API_TOKEN"] ?? "",
    accountId: process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "",
    stage: (index === -1 ? undefined : process.argv[index + 1]) ?? "prod",
    say: (text) => console.error(text),
  });

  console.log(`FARSTEP_WORKSPACE_IMAGE=${images.workspace}`);
  console.log(`FARSTEP_SANDBOX_IMAGE=${images.sandbox}`);
}
