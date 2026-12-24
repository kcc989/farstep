/**
 * A temporary Worker with one container, in the account that Farstep runs in (builder/worker.ts).
 * `bun run setup` builds the images in one (scripts/cloud-build.ts), and an update from the app
 * runs the whole setup in one (lib/Updates.ts). Runs in Bun and in a Worker.
 */

const CF = "https://api.cloudflare.com/client/v4";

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

export interface Account {
  readonly token: string;
  readonly accountId: string;
}

interface Answer<T> {
  readonly success: boolean;
  readonly errors?: ReadonlyArray<{ readonly code: number; readonly message: string }>;
  readonly result: T;
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tries again every 3 s until it works or the time is over, then fails with the last error. */
export const until = async <T>(ms: number, attempt: () => Promise<T>) => {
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

export const api = ({ token, accountId }: Account) => {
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

export type Api = ReturnType<typeof api>;

/** Deletes the temporary Worker with its container application, if they are there. */
export const removeBuilder = async ({ raw, call, remove }: Api, name: string) => {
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

/** Where a temporary Worker answers, and the key that it asks for. */
export interface Place {
  readonly url: string;
  readonly key: string;
}

/** Uploads the temporary Worker. `code` is builder/worker.ts as JavaScript. */
export const createBuilder = async ({ call }: Api, name: string, code: string): Promise<Place> => {
  const key = [...crypto.getRandomValues(new Uint8Array(24))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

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

  return { url: `https://${name}.${subdomain}.workers.dev`, key };
};

export const callBuilder = async <T>(
  { url, key }: Place,
  path: "/start" | "/status" | "/stop",
  body?: BuildRequest,
) => {
  const init: RequestInit = {
    method: "POST",
    headers: { "x-build-key": key },
    signal: AbortSignal.timeout(90_000),
  };

  if (body !== undefined) init.body = JSON.stringify(body);

  const response = await fetch(`${url}${path}`, init);

  if (!response.ok)
    throw new Error(
      `The builder answered HTTP ${response.status} ${(await response.text()).slice(0, 300)}`,
    );

  // SAFETY: builder/worker.ts answers each path with this shape.
  return (await response.json()) as T;
};
