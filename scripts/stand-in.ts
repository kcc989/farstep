import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/**
 * Puts the scripted model (stand-in-agents.js) into the package that the server asks its models
 * with. Farstep's own agent asks from the server, so there is no address to change.
 */

const PI_OPENROUTER = `${import.meta.dirname}/../node_modules/@earendil-works/pi-ai/dist/providers/openrouter.js`;
const BESIDE = PI_OPENROUTER.replace("openrouter.js", "stand-in-agents.js");
const END = "// The stand-in ends here.\n";

// A new file each time: Bun links the installed one to its cache, which other jobs use.
const write = (text: string) => {
  writeFileSync(`${PI_OPENROUTER}.new`, text);
  renameSync(`${PI_OPENROUTER}.new`, PI_OPENROUTER);
};

/**
 * With a key, the stand-in answers only requests that have this key, so what a killed run leaves in
 * the package does nothing to a real deployment. Gives what puts the package back.
 */
export const putStandIn = (key: string | null = null) => {
  const found = readFileSync(PI_OPENROUTER, "utf8");
  // A killed run left its lines.
  const before = found.includes(END) ? found.slice(found.indexOf(END) + END.length) : found;

  if (!before.includes("export function openrouterProvider()"))
    throw new Error("pi-ai has another form: the stand-in does not fit.");

  copyFileSync(`${import.meta.dirname}/stand-in-agents.js`, BESIDE);
  write(
    `import { answerHere } from "./stand-in-agents.js";\nanswerHere(${JSON.stringify(key)});\n${END}${before}`,
  );

  return () => {
    write(before);

    if (existsSync(BESIDE)) rmSync(BESIDE);
  };
};
