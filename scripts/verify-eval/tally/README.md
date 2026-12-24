# tally

Adds up a CSV of expenses, for each category. No dependencies: Node only.

```sh
node tally.js report examples/may.csv
npm test
```

The file has a header, then one expense on each line: `date,category,amount`.

```
food        42.50
travel     310.00
total      352.50
```

A file that cannot be read, or a line that is not an expense, is an error on stderr and exit code 1.
A file with only the header prints `No expenses.`
