/** The expenses of a CSV text, with the amounts in cents. */
export const parse = (text) =>
  text
    .trim()
    .split("\n")
    .slice(1)
    .map((line, index) => {
      const [date, category, amount] = line.split(",");
      const cents = Math.round(Number(amount) * 100);

      if (!date || !category || Number.isNaN(cents))
        throw new Error(`Line ${index + 2} is not an expense: ${line}`);

      return { date, category, cents };
    });

/** The sum of each category in cents, by name. */
export const totals = (expenses) => {
  const sums = new Map();

  for (const { category, cents } of expenses) sums.set(category, (sums.get(category) ?? 0) + cents);

  return [...sums].toSorted(([a], [b]) => a.localeCompare(b));
};

const line = (name, cents) => `${name.padEnd(10)}${(cents / 100).toFixed(2).padStart(8)}`;

export const table = (sums) =>
  sums.length === 0
    ? "No expenses."
    : [
        ...sums.map(([name, cents]) => line(name, cents)),
        line(
          "total",
          sums.reduce((all, [, cents]) => all + cents, 0),
        ),
      ].join("\n");
