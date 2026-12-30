/**
 * In the place of the Artifacts binding on a local server: each call goes to artifacts.ts, which
 * keeps the repositories in Git on this machine. Runs in a Worker.
 */
const ask = async (at, namespace, method, ...args) => {
  const response = await fetch(`${at}/call`, {
    method: "POST",
    body: JSON.stringify({ namespace, method, args }),
  });

  const { code, message, value } = await response.json();

  if (message !== undefined) throw Object.assign(new Error(message), { code });

  return value;
};

export const localArtifacts = (at, namespace) => {
  const call = (method, ...args) => ask(at, namespace, method, ...args);

  return {
    create: (name, options) => call("create", name, options),
    list: () => call("list"),
    delete: (name) => call("delete", name),
    import: () => Promise.reject(new Error("The local server imports no repository.")),
    get: async (name) => {
      await call("info", name);

      return {
        info: () => call("info", name),
        createToken: () => Promise.resolve({ plaintext: "local" }),
        fork: (copy) => call("fork", name, copy),
        log: ({ ref = "HEAD", limit = 100 }) =>
          call("log", name, ref).then((all) => all.slice(0, limit)),
        readTree: (tree) =>
          tree.recursive === undefined
            ? call("readTree", name, tree)
            : call("readFiles", name, tree.ref ?? "HEAD"),
        readBlob: async (hash) => {
          const text = await call("readBlob", name, hash);

          return text === null ? null : new Blob([text]);
        },
        readFile: async ({ path, ref }) => {
          const text = await call("readFile", name, ref, path);

          return text === null ? null : new Blob([text]);
        },
      };
    },
  };
};
