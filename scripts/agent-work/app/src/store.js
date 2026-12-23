import { readFile, writeFile } from "node:fs/promises";

/** Expenses in one JSON file, newest first. */
export function openStore(file) {
  const read = async () => {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return [];

      throw error;
    }
  };

  return {
    list: read,

    async add(expense) {
      const expenses = await read();
      const saved = { id: String(Date.now()), ...expense };

      expenses.unshift(saved);
      await writeFile(file, JSON.stringify(expenses, null, 2));

      return saved;
    },

    async find(id) {
      return (await read()).find((expense) => expense.id === id) ?? null;
    },
  };
}
