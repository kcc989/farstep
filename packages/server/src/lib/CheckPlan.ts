import * as Schema from "effect/Schema";
import * as Acceptance from "./Acceptance.ts";

/**
 * The check plan: what must be true after a change, and the cheapest check that would show it if
 * it were not. It is on trial. On the first run of a change the verifier plays its plan, and then
 * does the wide run as always. Only the wide run is the proof, so a poor plan harms nothing. The
 * project keeps what each of the two found. See docs/review-agents.md, "The check plan".
 *
 * Pure: the thread keeps the plan (Thread.ts), and the project the comparison (lib/Reviews.ts).
 */

/** Changes that are compared before the owner decides. */
export const TRIAL = 20;

const MAX_CLAIMS = 8;

/** A change to more files than this gets the wide run only. */
const MAX_FILES = 40;

/** A plan that Farstep refused this often is left out: it must never hold up the wide run. */
const MAX_REFUSED = 4;

export const Claim = Schema.Struct({
  id: Schema.String,
  /** What must be true, in one sentence. */
  claim: Schema.String,
  /** see: what a person sees. do: what a person does. rule: what the code decides, with no screen. */
  kind: Schema.Literals(["see", "do", "rule"]),
  check: Schema.Literals(["test", "command", "picture", "steps"]),
  /** The test, the command, the screen or the steps. */
  how: Schema.String,
  /** The changed files that it is about. */
  files: Schema.Array(Schema.String),
});

export type Claim = typeof Claim.Type;

export const Plan = Schema.Struct({ claims: Schema.Array(Claim) });

export type Plan = typeof Plan.Type;

const ClaimResult = Schema.Struct({
  id: Schema.String,
  result: Schema.Literals(["passed", "failed", "blocked"]),
  notes: Schema.String,
  output: Schema.optional(Schema.String),
  /** Only for a test: its output on the code before the change, where it must fail. */
  output_before: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Array(Schema.String)),
});

export const Results = Schema.Struct({ results: Schema.Array(ClaimResult) });

export type Results = typeof Results.Type;

/** What the verifier's thread keeps of the plan in one run. */
export const Kept = Schema.Struct({
  /** The turn. A run that starts again makes a new plan. */
  run: Schema.String,
  refused: Schema.Number,
  claims: Schema.Array(Claim),
  /** How likely each check shows a false claim, as System One sees it. Null: it was not asked. */
  likely: Schema.NullOr(Schema.Array(Schema.Number)),
  results: Schema.Array(ClaimResult),
  /** When the results came. Null: the plan was not played yet. */
  playedAt: Schema.NullOr(Schema.Number),
});

export type Kept = typeof Kept.Type;

export const fresh = (run: string): Kept => ({
  run,
  refused: 0,
  claims: [],
  likely: null,
  results: [],
  playedAt: null,
});

/* ---------- Which changes get a plan ---------- */

/** A fault here costs more than any run, so these always get the wide run. */
const RISKY = new Set(
  "access auth authentication authorization billing credential credentials crypto egress login merge merging migration migrations oauth password payment payments permission permissions policy schema secret secrets session sessions signin sql".split(
    " ",
  ),
);

const DEPENDENCIES =
  /(?:^|\/)(?:package\.json|[^/]*lock[^/]*\.(?:json|ya?ml)|[^/]+\.lockb?|Cargo\.toml|go\.(?:mod|sum)|requirements[^/]*\.txt|pyproject\.toml|Gemfile|Dockerfile)$/;

const isRisky = (path: string) => {
  const words = path
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);

  return (
    DEPENDENCIES.test(path) ||
    words.some((word, index) => RISKY.has(word) || (word === "sign" && words[index + 1] === "in"))
  );
};

/** The changed files that a run of the software can show. */
const shown = (files: ReadonlyArray<string>) => files.filter((file) => !Acceptance.isQuiet(file));

/** Whether a change to these files gets the wide run only. */
export const wideOnly = (files: ReadonlyArray<string>) => {
  const seen = shown(files);

  return seen.length === 0 || seen.length > MAX_FILES || seen.some(isRisky);
};

/* ---------- The plan ---------- */

const ENOUGH: Readonly<Record<Claim["kind"], ReadonlyArray<Claim["check"]>>> = {
  see: ["picture", "steps"],
  do: ["steps", "command"],
  rule: ["test", "command", "steps"],
};

const firstProblem = (problems: ReadonlyArray<string | null>) =>
  problems.find((problem) => problem !== null) ?? null;

/** Why a plan cannot be taken, or null. */
export const planProblem = (
  { claims }: Plan,
  /** The files that the change touches. */
  files: ReadonlyArray<string>,
): string | null => {
  if (claims.length === 0 || claims.length > MAX_CLAIMS) return `Give 1 to ${MAX_CLAIMS} claims.`;

  if (new Set(claims.map((item) => item.id)).size !== claims.length)
    return "Give each claim an id of its own.";

  const loose = shown(files).filter((file) => !claims.some((item) => item.files.includes(file)));

  if (loose.length > 0)
    return `These changed files belong to no claim: ${loose.join(", ")}. Say what must be true because of them, and name each one in "files".`;

  const page = shown(files).find(
    (file) =>
      Acceptance.isPage(file) &&
      !claims.some((item) => item.kind !== "rule" && item.files.includes(file)),
  );

  if (page !== undefined)
    return `${page} is a part of a page: a claim of the kind "see" or "do" must be about it.`;

  return firstProblem(
    claims.map((item) =>
      item.claim.trim() === "" || item.how.trim() === ""
        ? `${item.id}: say what must be true, and how you check it.`
        : ENOUGH[item.kind].includes(item.check)
          ? null
          : `${item.id}: a claim of the kind "${item.kind}" needs one of these checks: ${ENOUGH[item.kind].join(", ")}.`,
    ),
  );
};

/** Why the results of a plan cannot be taken, or null. */
export const resultsProblem = (claims: ReadonlyArray<Claim>, { results }: Results) => {
  const ids = results.map((item) => item.id);

  if (ids.length !== claims.length || claims.some((item) => !ids.includes(item.id)))
    return `Give one result for each of these claims: ${claims.map((item) => item.id).join(", ")}.`;

  return firstProblem(
    results.map((item) => {
      const check = claims.find((claim) => claim.id === item.id)?.check;
      const output = (item.output ?? "").trim();
      const pictures = item.files ?? [];

      if (item.notes.trim() === "") return `${item.id}: say in "notes" what you did and saw.`;

      if (item.result === "blocked") return null;

      if (check === "picture" && pictures.length === 0)
        return `${item.id}: give the picture in "files".`;

      if (check === "test" && item.result === "passed" && (item.output_before ?? "").trim() === "")
        return `${item.id}: give in "output_before" how the test fails on the code before the change. A test that also passes there shows nothing: choose another check and give the plan again.`;

      return output === "" && pictures.length === 0
        ? `${item.id}: a result needs evidence, in "output" or "files".`
        : null;
    }),
  );
};

/** What came of a call: what to keep, and what the verifier reads. */
export interface Step {
  readonly kept: Kept;
  /** Why it was not taken, or null. */
  readonly problem: string | null;
}

const refuse = (kept: Kept, problem: string): Step => {
  const refused = kept.refused + 1;

  return {
    kept: { ...kept, refused },
    problem: refused < MAX_REFUSED ? problem : "Leave the check plan out, and do the wide run now.",
  };
};

const isLeftOut = (kept: Kept) => kept.refused >= MAX_REFUSED;

/** A plan can be given again until its results are in: one check can turn out to show nothing. */
export const takePlan = (
  kept: Kept,
  given: Plan,
  files: ReadonlyArray<string>,
  likely: Kept["likely"],
): Step => {
  if (kept.playedAt !== null || isLeftOut(kept))
    return { kept, problem: "The check plan is over. Do the wide run now." };

  const problem = planProblem(given, files);

  return problem === null
    ? { kept: { ...kept, claims: given.claims, likely }, problem }
    : refuse(kept, problem);
};

export const takeResults = (kept: Kept, given: Results, now: number): Step => {
  if (kept.playedAt !== null || isLeftOut(kept))
    return { kept, problem: "The check plan is over. Do the wide run now." };

  if (kept.claims.length === 0) return refuse(kept, `Give the plan first, with ${PLAN_TOOL}.`);

  const problem = resultsProblem(kept.claims, given);

  return problem === null
    ? { kept: { ...kept, results: given.results, playedAt: now }, problem }
    : refuse(kept, problem);
};

const failedClaims = ({ claims, results }: Pick<Kept, "claims" | "results">) =>
  claims.filter((claim) =>
    results.some((item) => item.id === claim.id && item.result === "failed"),
  );

/** Why the result of the wide run cannot be taken yet, or null. */
export const proofProblem = (kept: Kept, given: Acceptance.Submission): string | null => {
  if (isLeftOut(kept)) return null;

  if (kept.playedAt === null)
    return `Do the check plan first: ${PLAN_TOOL}, then ${RESULT_TOOL}. This tool is for the wide run after it.`;

  const gone = failedClaims(kept).filter(
    (claim) => !given.scenarios.some((item) => item.id === claim.id),
  );

  return gone.length === 0
    ? null
    : `These claims of your check plan failed, so give each one as a scenario of your own with the same id: ${gone.map((claim) => claim.id).join(", ")}.`;
};

/** The plan and its results, when they can be compared with the wide run. */
export const playedOf = (kept: Kept) => (kept.playedAt === null ? null : kept);

/* ---------- The comparison ---------- */

/** What the plan and the wide run found in one change. */
export const Compared = Schema.Struct({
  /** The thread, the repository and the change. */
  id: Schema.String,
  title: Schema.String,
  claims: Schema.Number,
  failed: Schema.Number,
  blocked: Schema.Number,
  /** System One was clear that each check shows a false claim. Null: it was not asked. */
  clear: Schema.NullOr(Schema.Boolean),
  /** From the start of the run to the results of the plan. */
  planMs: Schema.Number,
  /** What the wide run took after that. */
  wideMs: Schema.Number,
  /** What failed only in the wide run, when no claim failed. */
  missed: Schema.Array(Schema.String),
});

export type Compared = typeof Compared.Type;

export const Trial = Schema.Struct({
  compared: Schema.Array(Compared),
  /** Changes that got no plan: a risky area, or too many files. */
  wide: Schema.Array(Schema.String),
});

export type Trial = typeof Trial.Type;

export const NO_TRIAL: Trial = { compared: [], wide: [] };

/** From the limits for the end of a turn (lib/SystemOne.ts). No test on code has confirmed it. */
const CLEAR = 0.7;

export const compare = (
  about: Pick<Compared, "id" | "title">,
  played: Kept,
  proof: ReadonlyArray<{ readonly id: string; readonly title: string; readonly result: string }>,
  startedAt: number,
  now: number,
): Compared => {
  const failed = failedClaims(played).length;
  const playedAt = played.playedAt ?? now;

  return {
    ...about,
    claims: played.claims.length,
    failed,
    blocked: played.results.filter((item) => item.result === "blocked").length,
    clear: played.likely === null ? null : played.likely.every((likely) => likely >= CLEAR),
    planMs: playedAt - startedAt,
    wideMs: now - playedAt,
    // With a failed claim the plan refused the change too, perhaps in other words.
    missed:
      failed > 0 ? [] : proof.flatMap((item) => (item.result === "failed" ? [item.title] : [])),
  };
};

const minutes = (ms: number) => {
  const count = Math.max(1, Math.round(ms / 60_000));

  return `${count} ${count === 1 ? "minute" : "minutes"}`;
};

const checksOf = ({ blocked, claims, failed }: Compared) =>
  `${claims} ${claims === 1 ? "check" : "checks"}${failed === 0 ? "" : `, ${failed} failed`}${blocked === 0 ? "" : `, ${blocked} could not run`}`;

/** One sentence or two for the summary of the run. */
export const summaryOf = (item: Compared) =>
  `Trial of the short check plan: ${checksOf(item)}, in ${minutes(item.planMs)}. The wide run took ${minutes(item.wideMs)} more${
    item.missed.length > 0
      ? ` and found what the plan missed: ${item.missed.join("; ")}.`
      : item.failed > 0
        ? "."
        : " and found no failure that the plan missed."
  }`;

const sum = (items: ReadonlyArray<number>) => items.reduce((total, item) => total + item, 0);

/** How the trial stands, for the agents and for the owner. */
export const describe = ({ compared, wide }: Trial) => {
  if (compared.length === 0 && wide.length === 0) return "";

  const missed = compared.filter((item) => item.missed.length > 0);
  const judged = compared.filter((item) => item.clear !== null);

  return [
    `Trial of the Verifier's short check plan: ${compared.length} of ${TRIAL} changes compared with the wide run. ${wide.length} other changes got the wide run only, because of a risky area or their size.`,
    ...(compared.length === 0
      ? []
      : [
          `- The plan missed a failure in ${missed.length} of ${compared.length} changes, and found one in ${compared.filter((item) => item.failed > 0).length}.`,
          `- Together the plans took ${minutes(sum(compared.map((item) => item.planMs)))}, with the start of the app, and the wide runs ${minutes(sum(compared.map((item) => item.wideMs)))} more.`,
          `- A check could not run in ${compared.filter((item) => item.blocked > 0).length} changes.`,
          `- System One judged ${judged.length} plans, and was clear about ${judged.filter((item) => item.clear === true).length}. Of those, ${judged.filter((item) => item.clear === true && item.missed.length > 0).length} missed a failure.`,
          ...missed.map((item) => `- Missed in "${item.title}": ${item.missed.join("; ")}`),
        ]),
  ].join("\n");
};

/** The turn that the project chat gets when the trial is over. */
export const overText = (trial: Trial) =>
  [
    "The trial of the Verifier's short check plan is over. Farstep wrote this message, not the owner, and the owner does not see it.",
    describe(trial),
    "The Verifier does only the wide run again from now on. Tell the owner the result in a few plain sentences: how often the plan missed a failure, and how much time it would save. Then ask if the plan should replace the wide run. That needs a change of Farstep's code, so start no thread for it before they say yes.",
  ].join("\n\n");

/* ---------- What the verifier is told ---------- */

export const PLAN_TOOL = "plan_submit";
export const RESULT_TOOL = "plan_result";

/** The part of the verifier's task about the plan. */
export const taskText = (dir: string) =>
  `This run has two parts. Farstep tries if a short plan finds what the wide run finds, so do them one after the other.

Part 1, the check plan:
- Before you install or start anything, also the browser, read the task and ${dir}/change.diff, and write the claims: what must be true now, and what stands next to the change and must still be as it was. Take only what this change can make false. Two or three are usual for a small change.
- For each claim choose the cheapest check that would show it if the claim were false:
  - test: one test, for a rule or a calculation. It must fail on the code before the change, or with the change taken out, and you must see that. Use one that is there, or write one in /tmp. What must still be as it was passes there too, so take a command for it.
  - command: one command or request, as a user of it does it.
  - picture: one picture of one screen, for color, wording and layout.
  - steps: the steps of a person in the app, for what happens after a press.
- What a person sees needs a picture or the steps, and what a person does needs the steps or the command. To read the code is no check.
- What your role says about a failure and about a fault that was there before holds here too. When a check needs the code before the change, take /tmp/before, made as your role says.
- Each changed file belongs to a claim, except documents, tests and settings of tools.
- Give the plan with ${PLAN_TOOL}. When it is taken, start only what its checks need, play them, and give the results with ${RESULT_TOOL}. When you see something that you did not expect, add a claim and give the plan again before the results.
- The plan replaces no check of part 2. Do not make it longer to be safe: part 2 finds what it misses, and that is what Farstep wants to know.

Part 2, the wide run:
- Do all that your role says, as if there had been no part 1, and give the result with ${Acceptance.PROOF_TOOL}. What part 1 looked at is no reason to leave something out or to look less closely.
- What you built and started in part 1 is there to use, but not what you saw there: play each scenario again, also one that is like a check of part 1.
- A claim that failed in part 1 is a scenario of your own in part 2, with the same id.`;

const result = {
  type: "object",
  properties: {
    id: { type: "string" },
    result: { type: "string", enum: ["passed", "failed", "blocked"] },
    notes: { type: "string", description: "What you did and saw, or why it could not run." },
    output: { type: "string", description: "The lines of real output, copied." },
    output_before: {
      type: "string",
      description: "Only for a test that passed: how it fails on the code before the change.",
    },
    files: {
      type: "array",
      items: { type: "string" },
      description: "Pictures that show it: absolute paths in the workspace.",
    },
  },
  required: ["id", "result", "notes"],
  additionalProperties: false,
} as const;

/** Only for the verifier. Both say no when its task asks for no plan. */
export const TOOLS = [
  {
    name: PLAN_TOOL,
    description:
      "Give your check plan, before you start anything. Only when your task asks for a check plan. The answer says if it is taken.",
    inputSchema: {
      type: "object",
      properties: {
        claims: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "A short id, such as plan-1." },
              claim: { type: "string", description: "What must be true, in one sentence." },
              kind: {
                type: "string",
                enum: ["see", "do", "rule"],
                description:
                  "see: what a person sees. do: what a person does. rule: what the code decides, with no screen.",
              },
              check: { type: "string", enum: ["test", "command", "picture", "steps"] },
              how: {
                type: "string",
                description: "The test, the command, the screen or the steps, and what you expect.",
              },
              files: {
                type: "array",
                items: { type: "string" },
                description: "The changed files that it is about, as the diff names them.",
              },
            },
            required: ["id", "claim", "kind", "check", "how", "files"],
            additionalProperties: false,
          },
        },
      },
      required: ["claims"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: RESULT_TOOL,
    description:
      "Give the results of your check plan, one for each claim. The wide run comes after it. Only when your task asks for a check plan.",
    inputSchema: {
      type: "object",
      properties: { results: { type: "array", items: result } },
      required: ["results"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
] as const;
