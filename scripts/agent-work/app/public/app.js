import { formatDate, formatMoney } from "./format.js";

const form = document.querySelector("#add");
const expenses = document.querySelector("#expenses");
const payments = document.querySelector("#payments");

const row = (left, small, right) => {
  const item = document.createElement("li");
  const text = document.createElement("span");
  const note = document.createElement("small");
  const amount = document.createElement("strong");

  text.textContent = `${left} `;
  note.textContent = small;
  amount.textContent = right;
  text.append(note);
  item.append(text, amount);

  return item;
};

const show = async () => {
  const [list, { payments: open }] = await Promise.all([
    fetch("/api/expenses").then((response) => response.json()),
    fetch("/api/balances").then((response) => response.json()),
  ]);

  expenses.replaceChildren(
    ...list.map((item) =>
      row(item.title, `${formatDate(item.date)}, paid by ${item.paidBy}`, formatMoney(item.cents)),
    ),
  );
  payments.replaceChildren(
    ...open.map((item) => row(`${item.from} pays ${item.to}`, "", formatMoney(item.cents))),
  );
};

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const data = new FormData(form);

  await fetch("/api/expenses", {
    method: "POST",
    body: JSON.stringify({
      title: data.get("title"),
      cents: Math.round(Number(data.get("amount")) * 100),
      paidBy: data.get("paidBy").trim(),
      people: data
        .get("people")
        .split(",")
        .map((name) => name.trim()),
      date: data.get("date"),
    }),
  });
  form.reset();
  await show();
});

await show();
