import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { balances, settle } from "./balances.js";
import { openStore } from "./store.js";

const PUBLIC = join(fileURLToPath(new URL("..", import.meta.url)), "public");

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

const json = (response, status, value) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};

const body = async (request) => {
  let text = "";

  for await (const chunk of request) text += chunk;

  return JSON.parse(text);
};

export function app(store) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");

    if (url.pathname === "/api/expenses" && request.method === "GET")
      return json(response, 200, await store.list());

    if (url.pathname === "/api/expenses" && request.method === "POST") {
      const { title, cents, paidBy, people, date } = await body(request);

      if (!title || !(cents > 0) || !paidBy || !people?.length)
        return json(response, 400, { error: "title, cents, paidBy and people are needed" });

      return json(response, 201, await store.add({ title, cents, paidBy, people, date }));
    }

    if (url.pathname === "/api/balances") {
      const totals = balances(await store.list());

      return json(response, 200, { totals, payments: settle(totals) });
    }

    const file = join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname);

    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" });
    createReadStream(file)
      .on("error", () => response.end("Not found"))
      .pipe(response);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);

  app(openStore(process.env.DATA_FILE ?? "data.json")).listen(port, () => {
    console.log(`http://localhost:${port}`);
  });
}
