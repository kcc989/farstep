import readme from "../../../README.md?raw";

export const REPOSITORY = "https://github.com/kcc989/farstep";
export const DOCS = "https://docs.farstep.dev";
export const COMMAND = "npx farstep";

/** The prompt that installs Farstep through a coding agent. The README holds the one text. */
const found = /```txt\n(Install Farstep[\s\S]*?)\n```/.exec(readme)?.[1];

if (found === undefined) throw new Error("README.md has no install prompt in a txt block.");

export const PROMPT = found;
