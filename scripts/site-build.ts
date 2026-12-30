/**
 * Which build of the docs site or the public site is live, so that a deploy does not publish the
 * same one again (.github/workflows/ci.yml).
 *
 *   bun ../../scripts/site-build.ts mark             after a build: name it in dist/build.txt
 *   bun scripts/site-build.ts live <mark> <domain>…  exits with 0 when each domain has that build
 *
 * The name is made of the finished files, so it counts all that they are built from. The site itself
 * says what it has: that stays right after a publish that failed, was made by hand or was rolled back.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toHostname } from "../packages/server/src/lib/DeployConfig.ts";

const MARK = "build.txt";
const ROOT = join(import.meta.dirname, "..");

/** What decides how the files are served, and is not in them: the stack, its domains and Alchemy. */
const serving = () => [
  readFileSync("alchemy.run.ts"),
  readFileSync(join(ROOT, "packages/server/src/lib/DeployConfig.ts")),
  readFileSync(join(ROOT, "bun.lock")),
  process.env["FARSTEP_DOCS_DOMAIN"] ?? "",
  process.env["FARSTEP_SITE_DOMAIN"] ?? "",
];

const mark = () => {
  const hash = createHash("sha256");

  const add = (part: string | Buffer) =>
    hash.update(createHash("sha256").update(part).digest("hex"));

  for (const part of serving()) add(part);

  for (const name of readdirSync("dist", { recursive: true, encoding: "utf8" }).toSorted()) {
    const path = join("dist", name);

    if (name === MARK || !statSync(path).isFile()) continue;

    add(name);
    add(readFileSync(path));
  }

  writeFileSync(join("dist", MARK), hash.digest("hex"));
};

/** No answer, or another one, means: publish. */
const has = async (domain: string, wanted: string) => {
  const host = toHostname(domain);

  if (host === undefined) return false;

  try {
    // The address is new each time, so that no cache answers for the site.
    const response = await fetch(`https://${host}/${MARK}?${crypto.randomUUID()}`, {
      signal: AbortSignal.timeout(10_000),
    });

    return response.ok && (await response.text()).trim() === wanted;
  } catch {
    return false;
  }
};

const [command, wanted = "", ...domains] = process.argv.slice(2);

if (command === "mark") mark();
else if (command === "live") {
  const found = await Promise.all(domains.map((domain) => has(domain, wanted)));

  process.exit(/^[0-9a-f]{64}$/.test(wanted) && found.length > 0 && found.every(Boolean) ? 0 : 1);
} else {
  console.error("commands: mark, live <mark> <domain>…");
  process.exit(2);
}
