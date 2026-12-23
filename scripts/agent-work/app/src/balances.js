/** What each person is owed (positive) or owes (negative), in cents. */
export function balances(expenses) {
  const totals = {};

  for (const expense of expenses) {
    const share = Math.round(expense.cents / expense.people.length);

    totals[expense.paidBy] = (totals[expense.paidBy] ?? 0) + expense.cents;

    for (const person of expense.people) totals[person] = (totals[person] ?? 0) - share;
  }

  return totals;
}

/** The payments that bring every balance to zero. */
export function settle(totals) {
  const owed = Object.entries(totals)
    .filter(([, cents]) => cents > 0)
    .map(([name, cents]) => ({ name, cents }));

  const owes = Object.entries(totals)
    .filter(([, cents]) => cents < 0)
    .map(([name, cents]) => ({ name, cents: -cents }));

  const payments = [];

  while (owed.length > 0 && owes.length > 0) {
    const cents = Math.min(owed[0].cents, owes[0].cents);

    payments.push({ from: owes[0].name, to: owed[0].name, cents });
    owed[0].cents -= cents;
    owes[0].cents -= cents;

    if (owed[0].cents === 0) owed.shift();

    if (owes[0].cents === 0) owes.shift();
  }

  return payments;
}
