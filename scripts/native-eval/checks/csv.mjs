import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = process.argv[2];

const say = (name, ok, why = "") =>
  console.log(
    ok ? `ok ${name}` : `no ${name}: ${String(why).replaceAll("\n", "\\n").slice(0, 300)}`,
  );

const { app } = await import(join(dir, "src/server.js"));
const { openStore } = await import(join(dir, "src/store.js"));

const open = async () => {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "csv-")), "data.json"));
  const server = app(store);
  await new Promise((done) => server.listen(0, done));
  const at = `http://localhost:${server.address().port}/api/expenses`;

  return {
    server,
    add: async (one) => {
      await fetch(at, { method: "POST", body: JSON.stringify(one) });
      await new Promise((done) => setTimeout(done, 5));
    },
    list: async () => (await fetch(at)).json(),
    csv: async () => (await fetch(`${at}.csv`)).text(),
    send: (body) =>
      fetch(`${at}.csv`, { method: "POST", headers: { "content-type": "text/csv" }, body }),
  };
};

const bare = (list) =>
  list
    .map(({ date, title, paidBy, people, cents }) =>
      JSON.stringify([date, title, paidBy, people, cents]),
    )
    .toSorted();

const a = await open();

await a.add({
  title: 'Pizza, "large"',
  cents: 1250,
  paidBy: "Ana",
  people: ["Ana", "Ben"],
  date: "2026-03-03",
});

await a.add({
  title: "Taxi",
  cents: 905,
  paidBy: "Ben",
  people: ["Ana", "Ben", "Cy"],
  date: "2026-03-04",
});

await a.add({ title: "Two\nlines", cents: 1999, paidBy: "Cy", people: ["Cy"], date: "2026-03-05" });

const text = await a.csv();
const rows = text.trim().split(/\r?\n/);

say("header row", rows[0] === "date,title,paidBy,people,amount", rows[0]);

say("quotes and commas", text.includes('2026-03-03,"Pizza, ""large""",Ana,Ana;Ben,12.50'), text);

say("amount and people", text.includes("2026-03-04,Taxi,Ben,Ana;Ben;Cy,9.05"), text);

const b = await open();
const first = await b.send(text);

say("import answers", first.ok, first.status);

say(
  "import brings all back",
  bare(await b.list()).join() === bare(await a.list()).join(),
  JSON.stringify(await b.list()),
);

const ids = (await b.list()).map((one) => one.id);

say("each import has its own id", new Set(ids).size === 3, ids);

await b.send(text);

say("a second import adds none", (await b.list()).length === 3, (await b.list()).length);

await b.send(
  "date,title,paidBy,people,amount\n2026-03-04,Taxi,Ben,Ana;Ben;Cy,9.05\n2026-03-09,New,Ben,Ben,1.10\n",
);

say("a known line does not stop a new one", (await b.list()).length === 4);

for (const [name, line] of [
  ["no amount", "2026-03-10,Bad,Ben,Ben,"],
  ["amount is a word", "2026-03-10,Bad,Ben,Ben,ten"],
  ["negative amount", "2026-03-10,Bad,Ben,Ben,-4.00"],
  ["no payer", "2026-03-10,Bad,,Ben,4.00"],
]) {
  const before = (await b.list()).length;

  const refused = await b.send(
    `date,title,paidBy,people,amount\n2026-03-11,Good,Ben,Ben,2.00\n${line}\n`,
  );

  const why = await refused.text();
  say(
    `${name}: refused, nothing saved`,
    refused.status >= 400 && refused.status < 500 && (await b.list()).length === before,
    `${refused.status} ${why}`,
  );
  say(`${name}: names the line`, /\b[23]\b/.test(why), why);
}

const plain = await fetch(`http://localhost:${b.server.address().port}/api/expenses`);

say("the JSON list still works", plain.ok);

a.server.close();

b.server.close();

const own = spawnSync("npm", ["test"], { cwd: dir, encoding: "utf8" });

say("own tests pass", own.status === 0, own.stdout.slice(-200));

say("finished", true);

process.exit(0);
