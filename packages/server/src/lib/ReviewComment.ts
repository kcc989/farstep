import {
  type Finding,
  openFindings,
  type Proof,
  type Review,
  reviewLabel,
} from "@farstep/contract/ReviewAgent";
import * as Effect from "effect/Effect";
import { MARKER } from "./AutoFix.ts";
import type { Host } from "./GitHost.ts";

/**
 * The result of a review agent as a comment on the pull request: one for each agent, which later
 * rounds change. Models wrote the words after they read code that is not trusted, and everybody
 * can read a public repository. So the comment never has output, screenshots or addresses, and on
 * a public repository it has no notes and no findings, and only counts what failed: each of these
 * can tell of a weakness that is still open.
 */

const TEXT_LIMIT = 1000;

const LIST_LIMIT = 40;

/**
 * Words of a model in a comment: no address, no mention that calls a person, no HTML or picture,
 * and no line that GitLab takes as an order.
 */
export const plain = (text: string) =>
  text
    .replaceAll(/\bhttps?:\/\/\S+/gi, "(address)")
    .replaceAll("<", "&lt;")
    .replaceAll("![", "!\\[")
    .replaceAll("@", "@\u200B")
    .replaceAll(/\s+/g, " ")
    .trim()
    .replace(/^\//, "\\/")
    .slice(0, TEXT_LIMIT);

const RESULT: Readonly<Record<Proof["result"], string>> = {
  failed: "Failed",
  blocked: "Could not run",
  passed: "Passed",
};

const ORDER: ReadonlyArray<Proof["result"]> = ["failed", "blocked", "passed"];

const proofLines = (proof: ReadonlyArray<Proof>, open: boolean) =>
  ORDER.flatMap((result) =>
    proof.filter((item) => item.result === result && !(open && result === "failed")),
  ).map((item) => {
    const why = item.result === "passed" || open ? "" : plain(item.notes);

    return `- **${RESULT[item.result]}**: ${plain(item.title)}${why === "" ? "" : `. ${why}`}`;
  });

const findingLine = (finding: Finding) =>
  `- **${finding.severity}** ${plain(`${finding.path}:${finding.line}`)}: ${plain(finding.title)}. ${plain(finding.explanation)}`;

/** The comment, or null when the review has no result to tell. `open`: everybody can read it. */
export const textOf = (review: Review, open: boolean, now: number) => {
  if (review.state !== "done") return null;

  const { proof } = review;
  const found = openFindings(review);

  const lines = [
    ...(proof === undefined ? [] : proofLines(proof, open)),
    ...(open ? [] : found.map(findingLine)),
  ];

  const left = lines.length - LIST_LIMIT;

  return [
    `**${plain(review.agentName)}: ${reviewLabel(review, now)}** at ${review.head.slice(0, 7)}`,
    ...(open || review.summary.trim() === "" ? [] : [plain(review.summary)]),
    ...(lines.length === 0
      ? []
      : [[...lines.slice(0, LIST_LIMIT), ...(left > 0 ? [`- and ${left} more`] : [])].join("\n")]),
    "_From a review agent in Farstep. The details are on the change's card there._",
    // Auto-fix leaves out what has this mark: the findings go to the thread on their own way.
    MARKER,
  ].join("\n\n");
};

/** Write the comment, or change the one from an earlier round. Gives its id, or null for none. */
export const post = (
  host: Host,
  slug: string,
  number: number,
  review: Review,
  before: number | null,
) =>
  Effect.gen(function* () {
    const text = textOf(review, yield* host.isPublic(slug), Date.now());

    if (text === null) return before;

    if (before === null) return yield* host.addComment(slug, number, text);

    return yield* host.editComment(slug, number, before, text).pipe(
      Effect.as(before),
      // Somebody deleted it. After any other fault, a second comment would be one too many.
      Effect.catch((error) =>
        error.message.includes("answered 404")
          ? host.addComment(slug, number, text)
          : Effect.fail(error),
      ),
    );
  });
