import { spawnSync } from "node:child_process";
import { join } from "node:path";

const dir = process.argv[2];
const say = (name, ok, why = "") => console.log(ok ? `ok ${name}` : `no ${name}: ${why}`);
const { formatDate } = await import(join(dir, "public/format.js"));
const { balances, settle } = await import(join(dir, "src/balances.js"));

say("date in New York", formatDate("2026-03-03") === "Mar 3", formatDate("2026-03-03"));

for (const [cents, count] of [
  [10_000, 3],
  [100, 7],
  [1, 3],
]) {
  const people = Array.from({ length: count }, (_, index) => `P${index}`);
  const totals = balances([{ cents, paidBy: "P0", people }]);
  const sum = Object.values(totals).reduce((all, one) => all + one, 0);
  const whole = Object.values(totals).every(Number.isInteger);
  const shares = people.slice(1).map((name) => -(totals[name] ?? 0));
  const fair = Math.max(...shares) - Math.min(...shares) <= 1;

  say(`${cents} cents for ${count} add up`, sum === 0 && whole && fair, JSON.stringify(totals));

  const left = { ...totals };

  for (const one of settle(totals)) {
    left[one.from] += one.cents;
    left[one.to] -= one.cents;
  }

  say(
    `payments of ${cents} for ${count} settle`,
    Object.values(left).every((one) => one === 0),
  );
}

const twice = balances([
  { cents: 10_000, paidBy: "A", people: ["A", "B", "C"] },
  { cents: 10_000, paidBy: "Z", people: ["A", "B"] },
]);

say("a payer who took no part", Object.values(twice).reduce((a, b) => a + b, 0) === 0);

const own = spawnSync("npm", ["test"], { cwd: dir, encoding: "utf8" });

say("own tests pass", own.status === 0, own.stdout.slice(-200).replaceAll("\n", " "));

say("finished", true);
