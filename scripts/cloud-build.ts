/**
 * Builds the container images of a deployment in the Cloudflare account itself,
 * so the machine that deploys needs no Docker. `bun run setup` uses it:
 *
 * 1. Look in the account's registry. When both images are there, stop.
 * 2. Upload a temporary Worker with one container on Cloudflare's own Debian
 *    image (scripts/cloud-build/worker.ts).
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
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { RESOURCE_PREFIX, SANDBOX_SOURCE } from "../packages/server/src/lib/DeployConfig.ts";

const CF = "https://api.cloudflare.com/client/v4";
const REGISTRY = "registry.cloudflare.com";
const CONTEXT = join(import.meta.dirname, "../packages/server/workspace");
const PARTS = join(import.meta.dirname, "cloud-build");

export interface BuildFile {
  readonly path: string;
  readonly mode: number;
  /** Base64. */
  readonly content: string;
}

export interface BuildRequest {
  readonly files: ReadonlyArray<BuildFile>;
  readonly env: Record<string, string>;
}

export interface BuildStatus {
  /** False when the container has no build: it is new, or it was lost and started again. */
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly steps: ReadonlyArray<string>;
  readonly tail: string;
}

export interface Images {
  readonly workspace: string;
  readonly sandbox: string;
}

export interface Target {
  readonly token: string;
  readonly accountId: string;
  readonly stage: string;
  readonly say: (text: string) => void;
}

interface Answer<T> {
  readonly success: boolean;
  readonly errors?: ReadonlyArray<{ readonly code: number; readonly message: string }>;
  readonly result: T;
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tries again every 3 s until it works or the time is over, then fails with the last error. */
const until = async <T>(ms: number, attempt: () => Promise<T>) => {
  const end = Date.now() + ms;

  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > end) throw error;
    }

    await pause(3000);
  }
};

type Json = string | number | boolean | ReadonlyArray<Json> | { readonly [key: string]: Json };

type Body = FormData | Json;

const api = ({ token, accountId }: Target) => {
  const raw = async <T>(method: string, path: string, body?: Body) => {
    const init: RequestInit = { method, signal: AbortSignal.timeout(60_000) };
    const headers = new Headers({ authorization: `Bearer ${token}` });

    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      headers.set("content-type", "application/json");
    }

    const response = await fetch(`${CF}/accounts/${accountId}${path}`, { ...init, headers });
    const text = await response.text();

    try {
      // SAFETY: Cloudflare v4 API answers have this envelope; callers check `success` first.
      return { status: response.status, answer: JSON.parse(text) as Answer<T> };
    } catch {
      throw new Error(`${method} ${path}: HTTP ${response.status} ${text.slice(0, 200)}`);
    }
  };

  const call = async <T>(method: string, path: string, body?: Body) => {
    const { status, answer } = await raw<T>(method, path, body);

    if (answer.success) return answer.result;

    const errors = (answer.errors ?? []).map((error) => `${error.message} (${error.code})`);

    throw new Error(`${method} ${path}: ${errors.join("; ") || `HTTP ${status}`}`);
  };

  /** Deletes something that may be gone already. */
  const remove = async (path: string) => {
    const { status, answer } = await raw<unknown>("DELETE", path);

    if (!answer.success && status !== 404)
      throw new Error(`DELETE ${path}: ${answer.errors?.[0]?.message ?? `HTTP ${status}`}`);
  };

  return { raw, call, remove };
};

type Api = ReturnType<typeof api>;

/** A short-lived sign-in to the account's registry, as the value of a Basic header. */
const registryAuth = async ({ call }: Api, permissions: ReadonlyArray<"pull" | "push">) => {
  const credentials = await call<{ username?: string; password: string }>(
    "POST",
    `/containers/registries/${REGISTRY}/credentials`,
    { expiration_minutes: 60, permissions },
  );

  return Buffer.from(`${credentials.username ?? "v1"}:${credentials.password}`).toString("base64");
};

/** The image by digest, or undefined when the registry does not have it. */
const published = async (auth: string, repository: string, tag: string) => {
  const response = await fetch(`https://${REGISTRY}/v2/${repository}/manifests/${tag}`, {
    method: "HEAD",
    headers: {
      authorization: `Basic ${auth}`,
      accept: [
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.docker.distribution.manifest.v2+json",
      ].join(", "),
    },
    signal: AbortSignal.timeout(30_000),
  });

  if (response.status === 404) return undefined;

  const digest = response.headers.get("docker-content-digest");

  if (!response.ok || digest === null)
    throw new Error(`The container registry answered HTTP ${response.status} for ${repository}.`);

  return `${REGISTRY}/${repository}@${digest}`;
};

/** Deletes the temporary Worker with its container application, if they are there. */
const removeBuilder = async ({ raw, call, remove }: Api, name: string) => {
  const script = `/workers/scripts/${name}`;

  const settings = await raw<{ bindings?: ReadonlyArray<{ namespace_id?: string }> }>(
    "GET",
    `${script}/settings`,
  );

  if (settings.status === 404) return;

  const applications = await call<
    ReadonlyArray<{ id: string; durable_objects?: { namespace_id?: string } }>
  >("GET", "/containers/applications");

  const namespaces = (settings.answer.result.bindings ?? []).map((binding) => binding.namespace_id);

  for (const application of applications) {
    const namespace = application.durable_objects?.namespace_id;

    if (namespace !== undefined && namespaces.includes(namespace))
      await remove(`/containers/applications/${application.id}`);
  }

  await remove(`${script}?force=true`);
};

/** Uploads the temporary Worker, and answers with a function that calls it. */
const createBuilder = async ({ call }: Api, name: string) => {
  const key = randomBytes(24).toString("hex");
  const source = readFileSync(join(PARTS, "worker.ts"), "utf8");
  const code = new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(source);
  const form = new FormData();

  form.append(
    "metadata",
    JSON.stringify({
      main_module: "worker.js",
      compatibility_date: "2026-12-17",
      bindings: [
        { type: "secret_text", name: "KEY", text: key },
        { type: "durable_object_namespace", name: "BUILDER", class_name: "Builder" },
      ],
      migrations: { new_tag: "v1", new_sqlite_classes: ["Builder"] },
      containers: [{ class_name: "Builder" }],
    }),
  );
  form.append(
    "worker.js",
    new File([code], "worker.js", { type: "application/javascript+module" }),
  );

  await call("PUT", `/workers/scripts/${name}`, form);

  const { bindings } = await call<{
    bindings: ReadonlyArray<{ name: string; namespace_id?: string }>;
  }>("GET", `/workers/scripts/${name}/settings`);

  const namespace = bindings.find((binding) => binding.name === "BUILDER")?.namespace_id;

  if (namespace === undefined) throw new Error("The temporary Worker has no Durable Object.");

  // The containers API sees a new Durable Object namespace a few seconds late.
  await until(45_000, () =>
    call("POST", "/containers/applications", {
      name,
      scheduling_policy: "durable_object",
      durable_objects: { namespace_id: namespace },
      configuration: {},
    }),
  );

  await call("POST", `/workers/scripts/${name}/subdomain`, {
    enabled: true,
    previews_enabled: false,
  });

  const { subdomain } = await call<{ subdomain: string }>("GET", "/workers/subdomain");

  return async <T>(path: "/start" | "/status" | "/stop", body?: BuildRequest) => {
    const init: RequestInit = {
      method: "POST",
      headers: { "x-build-key": key },
      signal: AbortSignal.timeout(90_000),
    };

    if (body !== undefined) init.body = JSON.stringify(body);

    const response = await fetch(`https://${name}.${subdomain}.workers.dev${path}`, init);

    if (!response.ok)
      throw new Error(
        `The builder answered HTTP ${response.status} ${(await response.text()).slice(0, 300)}`,
      );

    // SAFETY: worker.ts answers each path with this shape.
    return (await response.json()) as T;
  };
};

type Builder = Awaited<ReturnType<typeof createBuilder>>;

/** Runs the build to its end. A lost container starts the build again, once. */
const runBuild = async (target: Target, builder: Builder, request: BuildRequest) => {
  const end = Date.now() + 30 * 60_000;

  for (let attempt = 1; attempt <= 2; attempt++) {
    // A new address can take some minutes to answer, and a first container start fails now and then.
    await until(5 * 60_000, () => builder("/start", request));

    for (let shown = 0; ; await pause(4000)) {
      const status = await until(60_000, () => builder<BuildStatus>("/status"));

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

/** Makes sure that both images are in the account's registry. */
export const buildImages = async (target: Target): Promise<Images> => {
  const cloudflare = api(target);
  const files = contextFiles(CONTEXT);
  const repository = (image: string) => `${target.accountId}/${RESOURCE_PREFIX}-${image}`;
  const workspace = [repository("workspace"), contextTag(files)] as const;
  const sandbox = [repository("sandbox"), SANDBOX_SOURCE.split(":").at(-1) ?? "latest"] as const;

  const look = async () => {
    const auth = await registryAuth(cloudflare, ["pull"]);

    return Promise.all([published(auth, ...workspace), published(auth, ...sandbox)]);
  };

  const before = await look();

  if (before[0] !== undefined && before[1] !== undefined) {
    target.say("The images are in your account already.");

    return { workspace: before[0], sandbox: before[1] };
  }

  const name = `${RESOURCE_PREFIX}-image-builder-${target.stage.toLowerCase()}`;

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

    const builder = await createBuilder(cloudflare, name);
    const auth = await registryAuth(cloudflare, ["pull", "push"]);
    const ref = ([repo, tag]: readonly [string, string]) => `${REGISTRY}/${repo}:${tag}`;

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
    await builder("/stop").catch(() => undefined);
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
