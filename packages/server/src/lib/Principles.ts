import { PRINCIPLES_FILES, type PrinciplesFile } from "@farstep/contract/Principles";
import { ThreadId } from "@farstep/contract/Ids";
import { changesOf, type ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";

/**
 * The offer to write down a project's principles (contract Principles.ts), and what the thread
 * that drafts them is told. Pure: the project keeps the answer.
 */

/** What a person answered. "have": the files were there already, so nobody was asked. */
export const Answered = Schema.Struct({
  answer: Schema.Literals(["draft", "no", "have"]),
  threadId: Schema.NullOr(ThreadId),
});

export type Answered = typeof Answered.Type;

/**
 * Merged changes before the offer. By then the project has code to read, and the person has seen
 * agents work on it, so they know what they would want to tell them.
 */
const MERGES_BEFORE_OFFER = 3;

export const isTimeToOffer = (threads: ReadonlyArray<ThreadSummary>) =>
  threads.flatMap(changesOf).filter((change) => change.state === "merged").length >=
  MERGES_BEFORE_OFFER;

/** Where a principles file can be, the first that exists counts. */
export const placesOf = (file: string): ReadonlyArray<string> => [file, `docs/${file}`];

/** The principles files among the paths of a repository. */
export const presentIn = (paths: ReadonlyArray<string>) =>
  PRINCIPLES_FILES.filter((file) => placesOf(file).some((path) => paths.includes(path)));

/** Whether a repository has principles. SECURITY.md alone is often only an address for reports. */
export const hasPrinciples = (paths: ReadonlyArray<string>) =>
  presentIn(paths).some((file) => file !== "SECURITY.md");

export const DRAFT_TITLE = "Write down the project's principles";

const ABOUT: Record<PrinciplesFile, string> = {
  "PRODUCT.md":
    "who the product is for, what they use it for, what it does on purpose and what it does not, and how to choose when two good things conflict.",
  "DESIGN.md":
    "how it looks, behaves and speaks: layout, color and type rules, components to use again, words, states such as empty and error, accessibility. For software with no screen: the design of its commands or its API.",
  "SECURITY.md":
    "what is worth protecting, from whom, which inputs are not trusted, where the borders of trust are, the rules that code must keep, and which risks are accepted. This stops agents from too little care, and also from too much.",
};

/** The task of the thread that drafts them, in this repository that has the `present` ones. */
export const draftTask = (
  repository: string,
  present: ReadonlyArray<PrinciplesFile> = [],
) => `Draft the principles files of the repository ${repository}. AI agents and reviewers will follow them in all later work, so a wrong line does harm many times, and a vague line does nothing.

The files:
${PRINCIPLES_FILES.filter((file) => !present.includes(file))
  .map((file) => `- ${file}: ${ABOUT[file]}`)
  .join("\n")}
${present.length === 0 ? "" : `\nThe repository has ${present.join(" and ")} already. Read what is there, agree with it, and do not change it.\n`}
Put them in docs/ when the repository has that folder, else at the root. When one of them exists, keep what it says and add to it. A SECURITY.md that tells people how to report a problem keeps that part first.

Where the content comes from:
- Read the README, the docs, the agent instructions (AGENTS.md, CLAUDE.md), the code, the texts in the interface, the tests and the git history, and the project's instructions and memory.
- Write a rule only when you can point to something that shows it. End it with its source in short form, such as (README) or (src/auth.ts). A pattern that the code follows everywhere is a rule. One case is not.
- What the code does is not always what the owner wants. When the two could differ, ask.
- What the project lacks shows no decision: that there are no accounts yet does not mean that there must be none. Ask, or leave it out.
- Never write a guess, a general best practice, or a goal that nobody stated. Leave it out, or ask. Do not mark gaps with TODO or "to be decided" in the files.
- A description of the code is not a principle. Leave out what anyone sees when they open the file, such as color values, widths and what each function does. Keep a line only when an agent without it could make a wrong choice in new work.
- Write short, concrete lines that settle a decision. "Deleting asks first, in a dialog that names the thing" helps. "The product should be intuitive" does not. Ten good lines in a file are enough, and thirty is the most.

SECURITY.md may be public now or later. Never name an open weakness, a missing protection, an internal address or a secret in it, or in the commit or the change. A rule that the code breaks today is a weakness: leave the rule out of the file, and tell the owner in this thread what you found and where.

When a file would have almost nothing that you can show, do not make it, and say why.

Steps:
1. Read, then write the files with what you can show.
2. Check each line against its source once more. Delete the ones that do not hold and the ones that only describe.
3. Open the change.
4. In your last message, give the link and what you found, and then the questions that only the owner can answer: at most five, the ones whose answers would change most decisions. Give each one two or three likely answers to choose from. Report that you are blocked on these answers.
5. When the owner answers, put the answers in the files as the owner's words mean them, and update the change. A question that they skip stays out of the files.`;

/** For an agent that changes code. */
export const FOLLOW =
  "When the repository has PRODUCT.md, DESIGN.md or SECURITY.md (at its root or in docs/), read the ones that your task touches before you decide how to do it. They hold the owner's principles. When the task conflicts with one, follow the task and say so.";
