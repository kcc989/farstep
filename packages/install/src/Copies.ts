/** The rules for copies that need no disk, network or terminal. */

/** Why a name cannot be used, or undefined. 20 characters keeps every resource name whole. */
export const nameProblem = (name: string) =>
  /^[a-z][a-z0-9-]{0,18}[a-z0-9]$/.test(name)
    ? undefined
    : 'Use 2 to 20 letters, numbers and "-", and start with a letter.';

/** The values of a .env file, as scripts/setup.ts writes it. */
export const parseEnv = (text: string) => {
  const values = new Map<string, string>();

  for (const line of text.split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);

    if (match !== null) values.set(match[1] ?? "", (match[2] ?? "").replace(/^"(.*)"$/, "$1"));
  }

  return values;
};

/** Settings that choose the account and the copy a deploy or a removal acts on. */
const TARGET = /^(FARSTEP_|CLOUDFLARE_|ALCHEMY_)/;

/**
 * The environment for a command in a copy's checkout. Once a copy has settings,
 * only they choose its target: a CLOUDFLARE_API_TOKEN or FARSTEP_NAME left in the
 * shell must never point an update or a removal at another deployment.
 */
export const childEnv = (
  shell: NodeJS.ProcessEnv,
  saved: ReadonlyMap<string, string>,
  name: string,
): NodeJS.ProcessEnv => {
  const kept = Object.entries(shell).filter(
    ([key]) =>
      key === "ALCHEMY_HOME" || !(saved.size > 0 ? TARGET.test(key) : key === "ALCHEMY_STAGE"),
  );

  return { ...Object.fromEntries(kept), ...Object.fromEntries(saved), FARSTEP_NAME: name };
};

const parts = (text: string) => text.split(".").map((part) => Number.parseInt(part, 10) || 0);

/** Whether a version such as 1.4.10 is at least another. */
export const atLeast = (version: string, wanted: string) => {
  const have = parts(version);

  for (const [index, part] of parts(wanted).entries()) {
    const mine = have[index] ?? 0;

    if (mine !== part) return mine > part;
  }

  return true;
};
