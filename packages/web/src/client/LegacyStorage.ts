/**
 * A deployment that was renamed keeps its users signed in: browser storage keys
 * under the old name (VITE_FARSTEP_LEGACY_NAME) move to `farstep.` keys once.
 */
export const migrateStorage = () => {
  const legacy = import.meta.env.VITE_FARSTEP_LEGACY_NAME ?? "";

  if (legacy === "" || legacy === "farstep") return;

  const storage = globalThis.localStorage;
  const prefix = `${legacy}.`;

  for (const key of Object.keys(storage)) {
    if (!key.startsWith(prefix)) continue;

    const next = `farstep.${key.slice(prefix.length)}`;
    const value = storage.getItem(key);

    if (storage.getItem(next) === null && value !== null) storage.setItem(next, value);
    storage.removeItem(key);
  }
};
