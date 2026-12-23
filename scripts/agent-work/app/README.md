# Splitly

Split shared costs with friends. No dependencies: Node's own HTTP server and test runner.

```sh
npm start        # http://localhost:3000
npm test
```

- `src/server.js`: the HTTP API and the static files
- `src/store.js`: expenses, kept in one JSON file (`DATA_FILE`, default `data.json`)
- `src/balances.js`: who owes whom
- `public/`: the page, plain HTML, CSS and JavaScript

Amounts are whole cents everywhere except in the form.
