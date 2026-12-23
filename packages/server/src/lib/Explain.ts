import type { DiffFile } from "@farstep/contract/Review";
import * as Schema from "effect/Schema";
import { quote } from "./Box.ts";
import { filesOfPatch } from "./Diff.ts";

/**
 * The content of an explanation: what the agent hands in, and how it is checked against the
 * code. The agent names files and copies lines; Farstep finds those lines at the commit and
 * shows the file's own text, so a page cannot show code that is not there. Which parts are new
 * or changed comes from the diff, never from the agent. Pure: Thread.ts reads git.
 */

export const EXPLAIN_TOOL = "explain_page";

const MAX_CODE_LINES = 24;

/** A line longer than this is cut on the page: a minified file has one line. */
const MAX_LINE = 300;

/** The files that a page lists, the largest first. Its totals count all of them. */
const MAX_FILES = 120;

/** Lines of a file that show what a statement says. */
const Source = Schema.Struct({
  path: Schema.String,
  code: Schema.String,
  /** The lines are from before the change. */
  removed: Schema.optional(Schema.Boolean),
});

type Source = typeof Source.Type;

export const Submission = Schema.Struct({
  title: Schema.String,
  summary: Schema.String,
  /** The repository, for a thread with several. */
  repository: Schema.optional(Schema.String),
  /** The commit before the change, when the default branch does not say it. */
  base: Schema.optional(Schema.String),
  differences: Schema.optional(
    Schema.Array(Schema.Struct({ before: Schema.String, after: Schema.String, source: Source })),
  ),
  parts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      does: Schema.String,
      sources: Schema.Array(Source),
    }),
  ),
  links: Schema.Array(
    Schema.Struct({ from: Schema.String, to: Schema.String, does: Schema.String }),
  ),
  flows: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      steps: Schema.Array(
        Schema.Struct({
          part: Schema.String,
          to: Schema.optional(Schema.String),
          text: Schema.String,
          source: Source,
        }),
      ),
    }),
  ),
  choices: Schema.optional(
    Schema.Array(
      Schema.Struct({
        choice: Schema.String,
        gain: Schema.String,
        cost: Schema.String,
        /** The author's own words for the reason, copied; left out when there are none. */
        reason: Schema.optional(Schema.String),
        source: Source,
      }),
    ),
  ),
  check: Schema.optional(Schema.Array(Schema.Struct({ text: Schema.String, source: Source }))),
});

export type Submission = typeof Submission.Type;

/* ---------- What the page shows ---------- */

/** Lines as they are in the file, with the numbers of those that the change added. */
export interface Excerpt {
  readonly path: string;
  readonly from: number;
  readonly lines: ReadonlyArray<string>;
  readonly added: ReadonlyArray<number>;
  readonly removed: boolean;
}

export interface Part {
  readonly id: string;
  readonly name: string;
  readonly does: string;
  /** From the diff: its files are new, the change touches them, or it leaves them alone. */
  readonly state: "new" | "changed" | "same";
  /** Its row in the picture, from 0. */
  readonly row: number;
  readonly code: ReadonlyArray<Excerpt>;
}

export interface PageContent {
  readonly title: string;
  readonly summary: string;
  readonly repository: string;
  readonly head: string;
  /** The change's files; empty for a page about code that has no change. */
  readonly files: ReadonlyArray<Pick<DiffFile, "path" | "additions" | "deletions">>;
  readonly total: {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
  };
  readonly differences: ReadonlyArray<{
    readonly before: string;
    readonly after: string;
    readonly code: Excerpt;
  }>;
  readonly parts: ReadonlyArray<Part>;
  readonly links: ReadonlyArray<{
    readonly from: string;
    readonly to: string;
    readonly does: string;
  }>;
  readonly flows: ReadonlyArray<{
    readonly name: string;
    readonly steps: ReadonlyArray<{
      readonly part: string;
      readonly to: string | null;
      readonly text: string;
      readonly code: Excerpt;
    }>;
  }>;
  readonly choices: ReadonlyArray<{
    readonly choice: string;
    readonly gain: string;
    readonly cost: string;
    readonly reason: string | null;
    readonly code: Excerpt;
  }>;
  readonly check: ReadonlyArray<{ readonly text: string; readonly code: Excerpt }>;
}

/** The code that a submission is checked against. */
export interface Code {
  readonly repository: string;
  readonly head: string;
  readonly files: ReadonlyArray<DiffFile>;
  /** The text of a file at the commit, or before the change; null when it is not there. */
  readonly read: (path: string, removed: boolean) => string | null;
  /** Everything the author wrote about the change: the task, commits and the report. */
  readonly words: string;
}

const LIMITS = { parts: [2, 9], flows: [1, 3], steps: [2, 9] } as const;

const MOST = { differences: 4, choices: 4, check: 3 } as const;

const LISTS = ["differences", "choices", "check"] as const;

const plain = (text: string) => text.replaceAll(/\s+/g, " ").trim();

export const pathOf = (path: string) => path.trim().replace(/^\.?\//, "");

/** Every place in a submission that names code. */
export const sourcesOf = (given: Submission): ReadonlyArray<Source> => [
  ...(given.differences ?? []).map((item) => item.source),
  ...given.parts.flatMap((part) => part.sources),
  ...given.flows.flatMap((flow) => flow.steps.map((step) => step.source)),
  ...(given.choices ?? []).map((item) => item.source),
  ...(given.check ?? []).map((item) => item.source),
];

/** The numbers of the lines that the change added to a file. */
const addedIn = (file: DiffFile | undefined): ReadonlySet<number> => {
  const out = new Set<number>();
  let line = 0;

  for (const text of (file?.patch ?? "").split("\n")) {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text);

    if (hunk !== null) line = Number(hunk[1]);
    else if (text.startsWith("+")) out.add(line++);
    else if (!text.startsWith("-") && !text.startsWith("\\")) line++;
  }

  return out;
};

/** Where the copied lines stand in the file. Spaces and empty lines do not count. */
const placesOf = (file: string, code: string) => {
  const wanted = code.split("\n").flatMap((line) => (plain(line) === "" ? [] : [plain(line)]));

  const lines = file
    .split("\n")
    .flatMap((line, index) => (plain(line) === "" ? [] : [{ text: plain(line), at: index + 1 }]));

  return wanted.length === 0
    ? []
    : lines.flatMap((_line, start) => {
        const last = lines[start + wanted.length - 1];
        const first = lines[start];

        return first !== undefined &&
          last !== undefined &&
          wanted.every((text, index) => lines[start + index]?.text === text)
          ? [{ from: first.at, to: last.at }]
          : [];
      });
};

/** The lines without the spaces that all of them start with. */
const dedent = (lines: ReadonlyArray<string>) => {
  const depth = Math.min(
    ...lines.flatMap((line) => (line.trim() === "" ? [] : [line.length - line.trimStart().length])),
  );

  return lines.map((line) => line.slice(Number.isFinite(depth) ? depth : 0));
};

/** The excerpt that a source names, or what is wrong with it. */
const excerptOf = (source: Source, code: Code): Excerpt | string => {
  const path = pathOf(source.path);
  const removed = source.removed === true;
  const file = code.read(path, removed);
  const name = `${path}${removed ? " (before the change)" : ""}`;

  if (file === null) return `${name}: there is no such file.`;

  const [place, ...more] = placesOf(file, source.code);
  const start = JSON.stringify(plain(source.code).slice(0, 60));

  if (place === undefined)
    return `${name}: the lines that start with ${start} are not in the file. Copy whole lines that follow each other, with none left out.`;

  if (more.length > 0)
    return `${name}: the lines that start with ${start} are there ${more.length + 1} times. Copy the lines around them too.`;

  if (place.to - place.from >= MAX_CODE_LINES)
    return `${name}: the lines that start with ${start} are more than ${MAX_CODE_LINES}. Copy only those that show it.`;

  const added = addedIn(code.files.find((item) => item.path === path));

  return {
    path,
    from: place.from,
    lines: dedent(file.split("\n").slice(place.from - 1, place.to)).map((line) =>
      line.slice(0, MAX_LINE),
    ),
    added: removed
      ? []
      : Array.from({ length: place.to - place.from + 1 }, (_, index) => place.from + index).filter(
          (line) => added.has(line),
        ),
    removed,
  };
};

/** The names in backticks. A sentence or a command in backticks is not one name. */
const namesIn = (text: string) =>
  [...text.matchAll(/`([^`\n]+)`/g)].flatMap(([, name = ""]) =>
    /^[\w$@./:-]+(?:\(\))?$/.test(name) ? [name.replace(/\(\)$/, "")] : [],
  );

/** Each text with the code that has to hold the names it uses. */
const textsOf = (given: Submission) => [
  given.summary,
  ...(given.differences ?? []).flatMap((item) => [item.before, item.after]),
  ...given.parts.flatMap((part) => [part.name, part.does]),
  ...given.links.map((link) => link.does),
  ...given.flows.flatMap((flow) => [flow.name, ...flow.steps.map((step) => step.text)]),
  ...(given.choices ?? []).flatMap((item) => [item.choice, item.gain, item.cost]),
  ...(given.check ?? []).map((item) => item.text),
];

/** Names in the texts that stand nowhere in the change or in the files that the page shows. */
const unknownNames = (given: Submission, code: Code) => {
  const known = [
    ...code.files.flatMap((file) => [file.path, file.patch ?? ""]),
    ...sourcesOf(given).flatMap((source) => [
      pathOf(source.path),
      code.read(pathOf(source.path), source.removed === true) ?? "",
    ]),
  ].join("\n");

  return [...new Set(textsOf(given).flatMap(namesIn))].filter((name) => !known.includes(name));
};

const outside = (count: number, [least, most]: readonly [number, number]) =>
  count < least || count > most;

/** What is wrong with the picture itself: its parts, links and steps. */
const pictureProblems = (given: Submission) => {
  const ids = new Set(given.parts.map((part) => part.id));

  const named = [
    ...given.links.flatMap((link) => [link.from, link.to]),
    ...given.flows.flatMap((flow) =>
      flow.steps.flatMap((step) => [step.part, ...(step.to === undefined ? [] : [step.to])]),
    ),
  ];

  const linked = new Set(given.links.flatMap((link) => [link.from, link.to]));
  const lonely = given.parts.filter((part) => !linked.has(part.id));

  return [
    given.title.trim() === "" || given.summary.trim() === "" ? "Give a title and a summary." : "",
    outside(given.parts.length, LIMITS.parts)
      ? `Give ${LIMITS.parts[0]} to ${LIMITS.parts[1]} parts.`
      : "",
    ids.size < given.parts.length ? "Two parts have the same id." : "",
    ...given.parts.flatMap((part) =>
      part.sources.length === 0 ? [`The part "${part.id}" has no source.`] : [],
    ),
    ...lonely.map(
      (part) =>
        `The part "${part.id}" has no link. Link it to the part that uses it, or leave it out.`,
    ),
    outside(given.flows.length, LIMITS.flows)
      ? `Give ${LIMITS.flows[0]} to ${LIMITS.flows[1]} flows.`
      : "",
    ...given.flows.flatMap((flow) =>
      outside(flow.steps.length, LIMITS.steps)
        ? [`The flow "${flow.name}" needs ${LIMITS.steps[0]} to ${LIMITS.steps[1]} steps.`]
        : [],
    ),
    ...LISTS.flatMap((name) =>
      (given[name] ?? []).length > MOST[name]
        ? [`Give at most ${MOST[name]} items in "${name}".`]
        : [],
    ),
    ...[...new Set(named)].flatMap((id) => (ids.has(id) ? [] : [`There is no part "${id}".`])),
  ].filter((problem) => problem !== "");
};

/**
 * The row of each part: below every part that leads to it. A link that would close a circle
 * does not count, in the order that the agent gave them.
 */
export const rowsOf = (
  ids: ReadonlyArray<string>,
  links: ReadonlyArray<{ readonly from: string; readonly to: string }>,
): ReadonlyMap<string, number> => {
  const next = new Map<string, Array<string>>(ids.map((id) => [id, []]));

  const reaches = (from: string, to: string): boolean =>
    from === to || (next.get(from) ?? []).some((id) => reaches(id, to));

  for (const { from, to } of links) if (!reaches(to, from)) next.get(from)?.push(to);

  const rows = new Map(ids.map((id) => [id, 0]));

  // The longest way has one step less than there are parts.
  for (const _ of ids)
    for (const [from, all] of next)
      for (const to of all) rows.set(to, Math.max(rows.get(to) ?? 0, (rows.get(from) ?? 0) + 1));

  return rows;
};

const stateOf = (code: ReadonlyArray<Excerpt>, files: ReadonlyArray<DiffFile>): Part["state"] => {
  const touched = code.flatMap((item) => files.find((file) => file.path === item.path) ?? []);

  if (touched.length === 0) return "same";

  return touched.length === code.length && touched.every((file) => file.status === "added")
    ? "new"
    : "changed";
};

/** The page's content, or everything that the agent has to correct. */
export const check = (
  given: Submission,
  code: Code,
): { readonly content: PageContent } | { readonly problems: ReadonlyArray<string> } => {
  const found = new Map(sourcesOf(given).map((source) => [source, excerptOf(source, code)]));
  const words = plain(code.words);

  const problems = [
    ...pictureProblems(given),
    ...[...found.values()].flatMap((item) => (Schema.is(Schema.String)(item) ? [item] : [])),
    ...unknownNames(given, code).map(
      (name) => `\`${name}\` is not in the change or in the files that you show.`,
    ),
    ...(given.choices ?? []).flatMap(({ choice, reason }) =>
      reason === undefined || words.includes(plain(reason))
        ? []
        : [
            `The reason for "${choice}" is not in the author's words. Copy it exactly, or leave it out.`,
          ],
    ),
  ];

  // Each source was looked up above, and one that failed is a problem.
  const shown = (source: Source): Excerpt => {
    const item = found.get(source);

    return item === undefined || Schema.is(Schema.String)(item)
      ? { path: source.path, from: 1, lines: [], added: [], removed: false }
      : item;
  };

  if (problems.length > 0) return { problems: [...new Set(problems)] };

  const rows = rowsOf(
    given.parts.map((part) => part.id),
    given.links,
  );

  return {
    content: {
      title: given.title.trim(),
      summary: given.summary.trim(),
      repository: code.repository,
      head: code.head,
      files: code.files
        .map(({ path, additions, deletions }) => ({ path, additions, deletions }))
        .toSorted((a, b) => b.additions + b.deletions - a.additions - a.deletions)
        .slice(0, MAX_FILES),
      total: {
        files: code.files.length,
        additions: code.files.reduce((sum, file) => sum + file.additions, 0),
        deletions: code.files.reduce((sum, file) => sum + file.deletions, 0),
      },
      differences: (given.differences ?? []).map(({ before, after, source }) => ({
        before,
        after,
        code: shown(source),
      })),
      parts: given.parts.map(({ id, name, does, sources }) => {
        const excerpts = sources.map(shown);

        return {
          id,
          name,
          does,
          state: stateOf(excerpts, code.files),
          row: rows.get(id) ?? 0,
          code: excerpts,
        };
      }),
      links: given.links,
      flows: given.flows.map(({ name, steps }) => ({
        name,
        steps: steps.map(({ part, to, text, source }) => ({
          part,
          to: to ?? null,
          text,
          code: shown(source),
        })),
      })),
      choices: (given.choices ?? []).map(({ choice, gain, cost, reason, source }) => ({
        choice,
        gain,
        cost,
        reason: reason === undefined ? null : plain(reason),
        code: shown(source),
      })),
      check: (given.check ?? []).map(({ text, source }) => ({ text, code: shown(source) })),
    },
  };
};

/* ---------- What the agent is told ---------- */

const source = {
  type: "object",
  description: "Lines that show what the text says. Farstep looks them up in git.",
  properties: {
    path: { type: "string", description: "The file, from the root of the repository." },
    code: {
      type: "string",
      description: `1 to ${MAX_CODE_LINES} whole lines that follow each other, copied exactly, with no line numbers. Best 3 to 12.`,
    },
    removed: { type: "boolean", description: "True: the lines are from before the change." },
  },
  required: ["path", "code"],
  additionalProperties: false,
} as const;

const text = (description: string) => ({ type: "string", description });

export const TOOL = {
  name: EXPLAIN_TOOL,
  description:
    "Make an interactive page that explains a change or a part of the code: a picture of the parts, a walk through what happens, and the choices with their costs. Use it when a person asks to explain a change, a pull request or how code works, and the answer is more than a few sentences. First check out the commit that it is about, and read the code. Farstep checks each source against that commit, draws the page and saves it; the result says what to correct. Do not make such a page with page_write.",
  inputSchema: {
    type: "object",
    properties: {
      title: text("What it is about, in 3 to 8 words, such as: How sign-in tokens are renewed."),
      summary: text(
        "2 to 4 short sentences for a person who has not seen the code: what it does, and what is different for the people who use it.",
      ),
      repository: text("owner/name, only when your workspace has several repositories."),
      base: text(
        "Only for a change that is merged already: the commit before it. Check the change's own last commit out first.",
      ),
      differences: {
        type: "array",
        description: "Only for a change: up to 4 things that behave differently now.",
        items: {
          type: "object",
          properties: {
            before: text("What happened before, in one sentence."),
            after: text("What happens now, in one sentence."),
            source,
          },
          required: ["before", "after", "source"],
          additionalProperties: false,
        },
      },
      parts: {
        type: "array",
        description: `The ${LIMITS.parts[0]} to ${LIMITS.parts[1]} parts of the picture: the pieces that a person must know, not one for each file. Take in a part that did not change when the others need it.`,
        items: {
          type: "object",
          properties: {
            id: text("A short id, such as store."),
            name: text("1 to 4 words, such as Token store."),
            does: text("What it is for, in one or two sentences."),
            sources: { type: "array", items: source, description: "1 to 3." },
          },
          required: ["id", "name", "does", "sources"],
          additionalProperties: false,
        },
      },
      links: {
        type: "array",
        description: "Which part calls, starts or feeds which, in the direction of the work.",
        items: {
          type: "object",
          properties: {
            from: text("A part's id."),
            to: text("A part's id."),
            does: text("2 to 6 words, such as: asks for a new token."),
          },
          required: ["from", "to", "does"],
          additionalProperties: false,
        },
      },
      flows: {
        type: "array",
        description: `${LIMITS.flows[0]} to ${LIMITS.flows[1]} walks through the picture: the main case first, then a case that goes another way, such as a failure.`,
        items: {
          type: "object",
          properties: {
            name: text("The case in 2 to 6 words, such as: A token runs out."),
            steps: {
              type: "array",
              description: `${LIMITS.steps[0]} to ${LIMITS.steps[1]} steps, in the order in which they happen.`,
              items: {
                type: "object",
                properties: {
                  part: text("The part where it happens."),
                  to: text(
                    "The part that it calls or passes something to. Give it for each step that goes to another part.",
                  ),
                  text: text("What happens, in one or two short sentences."),
                  source,
                },
                required: ["part", "text", "source"],
                additionalProperties: false,
              },
            },
          },
          required: ["name", "steps"],
          additionalProperties: false,
        },
      },
      choices: {
        type: "array",
        description:
          "Up to 4 choices in the design that a person could have made another way. Leave out what is obvious.",
        items: {
          type: "object",
          properties: {
            choice: text("What was chosen, in one sentence."),
            gain: text("What it gives, in one sentence."),
            cost: text("What it costs, or what does not work because of it, in one sentence."),
            reason: text(
              "Why the author chose this, copied word for word from a commit message, the task or the report. Words that only say what was done are no reason. Leave it out when there is none; do not write your own.",
            ),
            source,
          },
          required: ["choice", "gain", "cost", "source"],
          additionalProperties: false,
        },
      },
      check: {
        type: "array",
        description:
          "Only for a change: up to 3 places that a person should look at before the merge, and why.",
        items: {
          type: "object",
          properties: { text: text("One or two sentences."), source },
          required: ["text", "source"],
          additionalProperties: false,
        },
      },
    },
    required: ["title", "summary", "parts", "links", "flows"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
} as const;

/** The rules for each text on the page, for the thread that explains and for a short reminder. */
export const WRITING = `How to write it:
- The reader is the owner of the project. They did not read the code, and they decide on it. Use plain words and short sentences. Put names from the code in backticks, and only names that are there.
- Say only what the code shows. Before you write a sentence, open the lines that prove it, and give those lines as its source. When you did not see it in the code, leave it out.
- Do not praise the change, and do not say that it is safe, fast, simple or complete. Say what it does.
- Do not guess why something was done. A reason goes in only when the author wrote it down.
- A cost is something that the code shows: more work, a limit, a case that is not handled. Name it as it is.
- Explain the behavior first and the files second. Leave out tests, formatting and small edits.`;

/** What the agent reads when its page was not taken. */
export const problemsText = (problems: ReadonlyArray<string>) =>
  `The page was not saved. Correct these and call ${EXPLAIN_TOOL} again with the whole content:\n${problems
    .slice(0, 20)
    .map((problem) => `- ${problem}`)
    .join("\n")}`;

/* ---------- Reading the code in a workspace ---------- */

/** The most of a diff, and of one file, that a page is checked against. */
const MAX_DIFF = 4_000_000;

const MAX_FILE = 1_000_000;

/** A commit or branch that is safe in a command, and no option. */
export const isRef = (ref: string) => /^\w[\w./~^-]{0,199}$/.test(ref);

/**
 * Prints what a page is checked against: the commit, the one before the change, the commit
 * messages, the diff, and each named file on both sides. Each part starts with `mark`, which
 * no file can know.
 */
export const readScript = (
  dir: string,
  base: string | null,
  defaultBranch: string,
  sources: ReadonlyArray<Pick<Source, "path" | "removed">>,
  mark: string,
) => {
  const git = "git -c core.quotePath=false";
  const start = (name: string) => `printf '%s %s\\n' ${quote(mark)} ${quote(name)}`;

  const files = [
    ...new Map(
      sources.map((item) => {
        const path = pathOf(item.path);
        const side = item.removed === true ? "old" : "new";

        return [`${side} ${path}`, { side, path }] as const;
      }),
    ),
  ];

  return [
    `cd /workspace/${quote(dir)} || exit 1`,
    "H=$(git rev-parse HEAD) || exit 1",
    base === null
      ? `R=$(git rev-parse -q --verify ${quote(`origin/${defaultBranch}`)} || git rev-parse -q --verify origin/HEAD || echo "$H")`
      : `R=$(git rev-parse -q --verify ${quote(`${base}^{commit}`)}) || { echo "There is no commit ${base}." >&2; exit 1; }`,
    'B=$(git merge-base "$R" HEAD) || B=$H',
    start("head"),
    'printf %s "$H"',
    start("log"),
    `git log --format=%B "$B..HEAD" | head -c 200000`,
    start("diff"),
    `${git} diff --no-color --no-ext-diff "$B" HEAD | head -c ${MAX_DIFF}`,
    ...files.flatMap(([key, { side, path }]) => [
      `if git cat-file -e ${side === "old" ? '"$B"' : '"$H"'}:${quote(path)} 2>/dev/null; then`,
      start(key),
      `git show ${side === "old" ? '"$B"' : '"$H"'}:${quote(path)} | head -c ${MAX_FILE}`,
      "fi",
    ]),
  ].join("\n");
};

/** What `readScript` printed, with the words that the person and the author wrote elsewhere. */
export const codeOf = (
  output: string,
  mark: string,
  repository: string,
  words: ReadonlyArray<string>,
): Code => {
  const parts = new Map(
    output
      .split(`${mark} `)
      .slice(1)
      .map((part) => {
        const end = part.indexOf("\n");

        return [part.slice(0, end), part.slice(end + 1)] as const;
      }),
  );

  return {
    repository,
    head: (parts.get("head") ?? "").trim(),
    files: filesOfPatch(parts.get("diff") ?? ""),
    read: (path, removed) => parts.get(`${removed ? "old" : "new"} ${path}`) ?? null,
    words: [parts.get("log") ?? "", ...words].join("\n"),
  };
};

/** The id of a page that a thread makes when a person asks: the same title is the same page. */
export const pageIdOf = (name: string) =>
  `explain-${name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")
    .slice(0, 50)}`.replace(/-$/, "");
