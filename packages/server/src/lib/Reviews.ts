import { ThreadId } from "@farstep/contract/Ids";
import { type Repository } from "@farstep/contract/Project";
import {
  canRun,
  covers,
  failedProof,
  type Finding,
  isProof,
  isRunning,
  isVerifier,
  MAX_REVIEW_AGENTS,
  MAX_REVIEW_RUNS,
  MAX_REVIEW_ROUNDS,
  openHigh,
  openProblems,
  type Proof,
  proofState,
  type Review,
  ReviewAgent,
  RUN_NOTES_LIMIT,
  RunNotes,
  runOf,
  wasBy,
} from "@farstep/contract/ReviewAgent";
import { REVIEW_PRESETS, VERIFIER } from "@farstep/contract/AgentFile";
import type { Run } from "@farstep/contract/Run";
import {
  type Attachment,
  changesOf,
  MAX_ATTACHMENTS,
  ThreadSummary,
} from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Acceptance from "./Acceptance.ts";
import type * as AgentFiles from "./AgentFiles.ts";
import type * as Kv from "./Kv.ts";
import * as ReviewAgents from "./ReviewAgents.ts";

/**
 * The review agents of one project: their settings, one record for each agent and change,
 * and the steps of the loop (review, send findings, review the fix). What comes next is
 * decided by ReviewAgents.next; a durable job runs `advance` when a thread changed.
 */

/** What this needs from the project and its threads. */
export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly thread: (id: ThreadId) => Effect.Effect<ThreadSummary | null, never, RuntimeContext>;
  readonly repositories: Effect.Effect<ReadonlyArray<Repository>, never, RuntimeContext>;
  /** The agents that the repositories bring with them. */
  readonly files: AgentFiles.AgentFiles;
  readonly newThreadId: () => ThreadId;
  /** Make the reviewer's thread, or find it. */
  readonly open: (
    id: ThreadId,
    title: string,
  ) => Effect.Effect<ThreadSummary, never, RuntimeContext>;
  readonly send: (
    reviewer: ThreadId,
    agent: ReviewAgent,
    target: ReviewAgents.Target,
    text: string,
    requestId: string,
    /** End the run that is under way first. */
    instead: boolean,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** End the turn that a reviewer runs. */
  readonly stop: (reviewer: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  /** Give the thread that made the change work, shown as a notice. */
  readonly ask: (
    thread: ThreadId,
    requestId: string,
    text: string,
    notice: string,
    /** A turn that runs gets it between two steps, where its provider can do that. */
    soon: boolean,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly waitForOwner: (
    thread: ThreadId,
    reason: string,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** No finding is open any more: a thread that waited for the owner because of them goes on. */
  readonly noProblems: (thread: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  /** Show the result in the reviewer's own thread. */
  readonly tell: (
    reviewer: ThreadId,
    text: string,
    shots: ReadonlyArray<Attachment>,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** What a thread was asked to do, up to now. */
  readonly askedOf: (thread: ThreadId) => Effect.Effect<ReviewAgents.Asked, never, RuntimeContext>;
  /** The files that a thread's change touches; null when they cannot be read. */
  readonly filesOf: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<ReadonlyArray<string> | null, never, RuntimeContext>;
  /** The files that are not the same in two commits of a change, with newer work of its base. */
  readonly changedBetween: (
    thread: ThreadId,
    repository: string,
    from: string,
    to: string,
  ) => Effect.Effect<ReadonlyArray<string> | null, never, RuntimeContext>;
  /** A review ended, with or without a result. */
  readonly finished: (review: Review) => Effect.Effect<void, never, RuntimeContext>;
  /** The time of a run is over: its reviewer stops what it does and gives what it has. */
  readonly hurry: (
    reviewer: ThreadId,
    requestId: string,
    limit: ReviewAgents.TimeLimit,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** Changes to this repository merge by a rule that needs the verifier to run each one. */
  readonly needsProof: (repository: string) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly erase: (reviewer: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  /** Run `advance` for this thread soon. */
  readonly later: (thread: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  /** Run `advance` for this review's thread after this time too. No other call moves it. */
  readonly retry: (
    review: Pick<Review, "id" | "threadId">,
    afterMs: number,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

/** What came of an agent's request for a review. `no` says why, and `later` is after the turn. */
export type Requested =
  | { readonly starts: "now" | "later" }
  | { readonly starts: "no"; readonly why: string };

/** A new round started while the result of the one before was on its way. */
const otherCommit = (given: string, wanted: string) =>
  `This result is about ${given}, and the review is about ${wanted} now. Stop here: the message about the new commit comes next.`;

const no = (why: string): Requested => ({ starts: "no", why });

const Agents = Schema.Array(ReviewAgent);

const AGENTS = "review-agents";

/** Ids are `thread:agent:repository`; before a thread had several changes, `thread:agent`. */
const reviewKey = (id: string) => `review:${id}`;

const reviewerKey = (id: string) => `reviewer:${id}`;

/** Which review a reviewer's thread works on. */
const reviewOfKey = (id: string) => `review-of:${id}`;

/** An agent asked for a review of this thread's change, which starts when no turn runs. */
const wantedKey = (thread: string) => `review-wanted:${thread}`;

/** What a thread has to hear of its reviews, until it has it. */
const askKey = (thread: string, request = "") => `review-ask:${thread}:${request}`;

const Ask = Schema.Struct({
  request: Schema.String,
  text: Schema.String,
  notice: Schema.String,
  soon: Schema.Boolean,
});

/** After a call to a thread that failed. */
const ASK_AGAIN_MS = 30_000;

/** The comment with the result of a review, on its pull request. */
export const commentKey = (id: string) => `review-comment:${id}`;

/** What is known about running one repository. */
const notesKey = (repository: string) => `run-notes:${repository.toLowerCase()}`;

const StoredNotes = Schema.Struct({
  ...RunNotes.fields,
  /** Checks in a row that could run nothing. */
  stuck: Schema.Number,
});

/**
 * The verifier's instructions from when it was off at first. A list that was saved then has it
 * with these words and off, which nobody chose. No save brings the words back.
 */
const OLD_VERIFIER = "Start the app the way the README says,";

const turnedOn = (agent: ReviewAgent) =>
  isVerifier(agent) && !agent.enabled && agent.instructions.startsWith(OLD_VERIFIER)
    ? { ...agent, enabled: true, instructions: VERIFIER.instructions }
    : agent;

const publicOf = (stored: ReviewAgents.Stored) => withoutOwn(ReviewAgents.seen(stored));

const withoutOwn = ({
  early: _early,
  told: _told,
  partial: _partial,
  patch: _patch,
  asked: _asked,
  answered: _answered,
  submitted: _submitted,
  gaveUp: _gaveUp,
  starts: _starts,
  retry: _retry,
  full: _full,
  maySkip: _maySkip,
  hurried: _hurried,
  ranAt,
  narrow: _narrow,
  ...review
}: ReviewAgents.Stored): Review =>
  ranAt === undefined ||
  ranAt === review.head ||
  isRunning(review, Date.now()) ||
  review.state === "failed"
    ? review
    : {
        ...review,
        summary: `This result is from the commit ${ranAt.slice(0, 7)}. Nothing that runs is different in the newer commits.\n\n${review.summary}`,
      };

const notStarted = ({ retry: _retry, ...stored }: ReviewAgents.Stored): ReviewAgents.Stored => ({
  ...stored,
  state: "failed",
  problem: "The reviewer could not start.",
  endedAt: Date.now(),
});

const mergedIn = (thread: ThreadSummary | null) =>
  (thread === null ? [] : changesOf(thread)).flatMap((change) =>
    change.state === "merged" ? [change.repository] : [],
  );

/** What a thread waits for its owner with. With no report, nobody knows what it needs. */
const needsOf = (author: ThreadSummary) =>
  author.report?.missing === true ? null : author.waitingReason;

const foundNotice = (names: string, count: number) =>
  `${names} found ${count} ${count === 1 ? "problem" : "problems"}. Your agent looks at ${count === 1 ? "it" : "them"} now.`;

const folderOf = (repository: Repository) => repository.slug.split("/").at(-1) ?? "repo";

const agentsFor = (list: ReadonlyArray<ReviewAgent>, slug: string) =>
  list.filter((agent) => covers(agent, slug));

export const make = (deps: Deps) => {
  const { kv } = deps;

  /** The agents in the project's settings. */
  const own = kv.get(Agents, AGENTS).pipe(
    Effect.map(Option.getOrElse((): ReadonlyArray<ReviewAgent> => REVIEW_PRESETS)),
    // A list that was saved before there was a verifier has none.
    Effect.map((list) => (list.some(isVerifier) ? list.map(turnedOn) : [VERIFIER, ...list])),
  );

  const withFiles = (list: ReadonlyArray<ReviewAgent>) =>
    deps.files.list.pipe(
      Effect.map((files) => {
        const names = new Set(list.map(({ name }) => name.toLowerCase()));

        return [
          ...list,
          // The project chat finds an agent by its name, so each has one of its own.
          ...files.map((agent) => {
            const name = [agent.name, `${agent.name} (${agent.file})`].find(
              (item) => !names.has(item.toLowerCase()),
            );

            const given = name ?? `${agent.name} (${agent.repository} ${agent.file})`;

            names.add(given.toLowerCase());

            return { ...agent, name: given };
          }),
        ];
      }),
    );

  const agents = Effect.flatMap(own, withFiles);

  /** The same, with the files as they are now. */
  const agentsNow = Effect.andThen(deps.files.refresh, agents);

  const notesOf = (repository: string) =>
    kv.get(StoredNotes, notesKey(repository)).pipe(Effect.map(Option.getOrNull));

  /** After a run: keep what it found out, and count the runs that could run nothing. */
  const learn = (repository: string, { proof = [], howToRun = "" }: ReviewAgents.Result) =>
    Effect.gen(function* () {
      const before = yield* notesOf(repository);
      const text = howToRun.trim().slice(0, RUN_NOTES_LIMIT);
      const ran = proof.some((item) => item.result !== "blocked");
      const keep = !ran || text === "" || before?.byOwner === true;

      yield* kv.put(StoredNotes, notesKey(repository), {
        repository,
        text: keep ? (before?.text ?? "") : text,
        byOwner: before?.byOwner ?? false,
        updatedAt: keep ? (before?.updatedAt ?? Date.now()) : Date.now(),
        stuck: ran ? 0 : (before?.stuck ?? 0) + 1,
      });
    });

  const storedAt = (key: string) =>
    kv.get(ReviewAgents.Stored, key).pipe(Effect.map(Option.getOrNull));

  const save = (stored: ReviewAgents.Stored) =>
    kv.put(ReviewAgents.Stored, reviewKey(stored.id), stored);

  const storedOf = (thread: string | null) =>
    kv
      .list(ReviewAgents.Stored, thread === null ? "review:" : `review:${thread}:`)
      .pipe(Effect.map((rows) => rows.map(([, stored]) => stored)));

  /** One agent's review of the change to one repository. */
  const reviewOf = (thread: string, agent: string, repository: string) =>
    storedOf(thread).pipe(
      Effect.map(
        (all) =>
          all.find(
            (stored) =>
              stored.agentId === agent &&
              stored.repository.toLowerCase() === repository.toLowerCase(),
          ) ?? null,
      ),
    );

  const ofReviewer = (id: string) =>
    kv
      .get(Schema.String, reviewOfKey(id))
      .pipe(
        Effect.flatMap((key) => (Option.isNone(key) ? Effect.succeed(null) : storedAt(key.value))),
      );

  const repositoryOf = (change: ReviewAgents.Change) =>
    deps.repositories.pipe(
      Effect.map(
        (all) =>
          all.find((repo) => repo.slug.toLowerCase() === change.repository.toLowerCase()) ?? null,
      ),
    );

  /** End a run of the verifier with no result. */
  const end = (stored: ReviewAgents.Stored, problem: string) =>
    Effect.gen(function* () {
      const { retry: _retry, ...rest } = stored;

      const ended: ReviewAgents.Stored = {
        ...rest,
        state: "failed",
        problem,
        endedAt: Date.now(),
      };

      // Saved first: the end of the reviewer's turn then finds a review that is over.
      yield* save(ended);

      yield* deps.stop(stored.reviewerId).pipe(
        // It still runs, so the next try must find it.
        Effect.onError(() =>
          Effect.gen(function* () {
            if ((yield* storedAt(reviewKey(stored.id))) !== null) yield* save(stored);
          }),
        ),
      );

      return ended;
    });

  /** The change merged while the verifier ran: nobody waits for the result any more. */
  const endMerged = (stored: ReviewAgents.Stored) =>
    end(stored, "Stopped, because the change was merged.");

  /**
   * A run with a limit first must give what it has, and when it does not, it ends. The merge waits
   * for this run, and so does the owner.
   */
  const keepTime = (stored: ReviewAgents.Stored, limit: ReviewAgents.TimeLimit) =>
    Effect.gen(function* () {
      const ranFor = Date.now() - stored.startedAt;

      if (ranFor >= limit.runMs + Acceptance.LAST_MS) {
        const ended = yield* end(stored, limit.overtime);

        return yield* deps.finished(publicOf(ended));
      }

      if (ranFor < limit.runMs || stored.hurried === true) return;

      yield* save({ ...stored, hurried: true });
      yield* deps.retry(stored, limit.runMs + Acceptance.LAST_MS - ranFor);
      yield* deps
        .hurry(stored.reviewerId, `review:${stored.id}:${stored.starts}:hurry`, limit)
        .pipe(Effect.catchCause((cause) => Effect.logWarning("reviewer not hurried", cause)));
    });

  /** Start a round. The record says "running" before any other object is asked. */
  const start = (
    agent: ReviewAgent,
    author: ThreadSummary,
    change: ReviewAgents.Change,
    repository: Repository,
    before: ReviewAgents.Stored | null,
    byOwner: boolean,
    /** The files that the change touches. Null: not read, or a person asked for this run. */
    files: ReadonlyArray<string> | null,
  ) =>
    Effect.gen(function* () {
      const reviewerId = before?.reviewerId ?? deps.newThreadId();
      const retry = ReviewAgents.retryOf(before);
      const instead = before !== null && retry === null && isRunning(before, Date.now());

      /** The last run was about an earlier change of the thread. */
      const isOther =
        before?.change !== undefined && change.key !== "" && before.change !== change.key;

      /** The verifier's last result about this change, also when a run after it had none. */
      const known = before === null || isOther ? [] : ReviewAgents.knownProof(before);
      const result = known.length === 0 ? null : before;

      /** No run got to its end yet: what is known is only what failed. */
      const partial = result !== null && (result.proof === undefined || result.partial === true);

      // A review with no result leaves nothing that a later round could go on from.
      const previous = isVerifier(agent)
        ? result === null
          ? null
          : ReviewAgents.ranAt(result)
        : retry === null
          ? before !== null && before.state === "done"
            ? before.head
            : null
          : retry.previous;

      const full = files === null || (retry !== null && before?.full === true);

      // How much to check is the verifier's choice. A merge that needs proof gets it only from the app.
      const maySkip = isVerifier(agent) && !full && !(yield* deps.needsProof(change.repository));

      // The same start again is no run of its own.
      const ended =
        before === null || retry !== null ? null : runOf(ReviewAgents.seen(before), Date.now());

      const runs = [...(before?.runs ?? []), ...(ended === null ? [] : [ended])];

      const fresh: ReviewAgents.Stored = {
        id: before?.id ?? `${author.id}:${agent.id}:${change.repository}`,
        agentId: agent.id,
        agentName: agent.name,
        ...(isVerifier(agent) ? { kind: "verify" as const } : undefined),
        threadId: author.id,
        reviewerId,
        repository: change.repository,
        head: change.head,
        state: "running",
        summary: before?.summary ?? "",
        problem: null,
        findings: before?.findings ?? [],
        rounds: byOwner ? 0 : (before?.rounds ?? 0),
        startedAt: Date.now(),
        endedAt: null,
        patch: change.patch,
        asked: null,
        answered: false,
        submitted: false,
        gaveUp: byOwner ? false : (before?.gaveUp ?? false),
        // The same start again has the same message id, so a reviewer that got it works once.
        starts: (before?.starts ?? 0) + (retry !== null && before?.head === change.head ? 0 : 1),
        ...(change.key === "" ? undefined : { change: change.key }),
        ...(runs.length === 0 ? undefined : { runs: runs.slice(-MAX_REVIEW_RUNS) }),
        ...(full ? { full } : undefined),
        ...(maySkip ? { maySkip } : undefined),
        ...(retry === null || before?.containerUsd === undefined
          ? undefined
          : { containerUsd: before.containerUsd }),
      };

      // The last proof stays on show until this run gives its own. That of another change does not.
      const stored =
        result === null
          ? fresh
          : {
              ...fresh,
              proof: known,
              proofHead: ReviewAgents.seen(result).proofHead ?? result.head,
              ...(previous === null ? undefined : { ranAt: previous }),
              ...(partial ? { partial } : undefined),
              ...(result.noApp === undefined ? undefined : { noApp: result.noApp }),
              // The first run of the app is about the whole change.
              ...(full || partial || (!maySkip && result.noApp !== undefined)
                ? undefined
                : { narrow: true }),
            };

      yield* save(stored);
      yield* kv.put(Schema.String, reviewOfKey(reviewerId), reviewKey(stored.id));

      const begin = Effect.gen(function* () {
        const summary = yield* deps.open(reviewerId, `${agent.name}: ${author.title}`);

        // The thread can be deleted meanwhile, and its reviews with it: then nothing starts.
        const gone = storedAt(reviewKey(stored.id)).pipe(Effect.map((now) => now === null));

        if (yield* gone) return yield* deps.erase(reviewerId);

        yield* kv.put(ThreadSummary, reviewerKey(reviewerId), summary);

        const round = {
          dir: folderOf(repository),
          title: author.title,
          // In each round: people can ask for more between two rounds.
          ...(yield* deps.askedOf(author.id)),
          answer: author.report?.summary ?? null,
          previous,
          cutShort: instead,
        };

        const text = isVerifier(agent)
          ? ReviewAgents.runRequest(stored, round, yield* notesOf(change.repository))
          : ReviewAgents.request(
              stored,
              round,
              agent,
              agent.shell === true ? yield* notesOf(change.repository) : null,
            );

        if (yield* gone) return;

        // Before the message: a run that nobody ends holds up the merge.
        const limit = ReviewAgents.limitOf(agent);

        if (limit !== null) yield* deps.retry(stored, limit.runMs);

        yield* deps.send(
          reviewerId,
          agent,
          {
            repository,
            threadId: author.id,
            branch: change.branch,
            pull: change.pull,
            head: change.head,
            previous,
            runs: isVerifier(agent),
            ...(agent.shell === true ? { shell: true } : undefined),
            // After smaller checks only, a run of the app plays the whole list.
            ...(stored.narrow === true
              ? {
                  passed: stored.noApp === "change" ? [] : Acceptance.passedIn(stored.proof ?? []),
                }
              : undefined),
            ...(maySkip ? { maySkip } : undefined),
          },
          text,
          `review:${stored.id}:${stored.starts}`,
          instead,
        );

        // Deleted while the message was on its way: it can have started the reviewer again.
        if (yield* gone) return yield* deps.erase(reviewerId);

        // The same for a merge: the stop came before there was a turn to end.
        if (
          isVerifier(agent) &&
          mergedIn(yield* deps.thread(author.id)).includes(change.repository)
        )
          yield* endMerged(stored);
      });

      yield* begin.pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* Effect.logError("review not started", cause);

            if ((yield* storedAt(reviewKey(stored.id))) === null) return;

            const failed = retry?.failed ?? 0;
            const wait = ReviewAgents.RETRY_MS[failed];

            if (wait === undefined) return yield* save(notStarted(stored));

            yield* save({
              ...stored,
              retry: { at: Date.now() + wait, failed: failed + 1, previous },
            });
            yield* deps.retry(stored, wait);
          }),
        ),
      );
    });

  /** A change that an agent leaves out: said on the change, with no reviewer. */
  const skip = (
    agent: ReviewAgent,
    author: ThreadSummary,
    change: ReviewAgents.Change,
    why: { readonly label: string; readonly help?: string },
  ) =>
    Effect.gen(function* () {
      const before = yield* reviewOf(author.id, agent.id, change.repository);
      const now = Date.now();
      const ended = before === null ? null : runOf(ReviewAgents.seen(before), now);
      const runs = [...(before?.runs ?? []), ...(ended === null ? [] : [ended])];

      yield* save({
        id: before?.id ?? `${author.id}:${agent.id}:${change.repository}`,
        agentId: agent.id,
        agentName: agent.name,
        ...(isVerifier(agent) ? { kind: "verify" as const } : undefined),
        threadId: author.id,
        reviewerId: before?.reviewerId ?? deps.newThreadId(),
        repository: change.repository,
        head: change.head,
        state: "skipped",
        summary: why.help ?? "",
        problem: why.label,
        findings: before?.findings ?? [],
        rounds: 0,
        startedAt: now,
        endedAt: now,
        patch: change.patch,
        asked: null,
        answered: false,
        submitted: false,
        gaveUp: false,
        starts: before?.starts ?? 0,
        ...(change.key === "" ? undefined : { change: change.key }),
        ...(runs.length === 0 ? undefined : { runs: runs.slice(-MAX_REVIEW_RUNS) }),
      });
    });

  /** Whether an agent that starts now looks at which files the change touches: that takes a call. */
  const needsFiles = (
    list: ReadonlyArray<ReviewAgent>,
    threadId: ThreadId,
    slug: string,
    next: typeof ReviewAgents.next,
  ) =>
    Effect.gen(function* () {
      const author = yield* deps.thread(threadId);

      const change =
        author === null
          ? undefined
          : ReviewAgents.changesToReview(author).find((item) => item.repository === slug);

      if (author === null || change === undefined) return false;

      for (const agent of list)
        if (isVerifier(agent) || agent.paths.length > 0) {
          const stored = yield* reviewOf(threadId, agent.id, slug);

          if (next(agent, stored, change, author, Date.now()) === "start") return true;
        }

      return false;
    });

  /** Why an agent does not start by itself, or null. */
  const leftOut = (
    agent: ReviewAgent,
    slug: string,
    files: ReadonlyArray<string> | null,
    asked: boolean,
  ) =>
    Effect.gen(function* () {
      // Files that could not be read are no reason to leave a review out.
      if (files !== null && !ReviewAgents.fits(agent.paths, files))
        return { label: "Skipped: no matching files" };

      if (!isVerifier(agent) || asked) return null;

      if (files !== null && Acceptance.nothingToRun(files))
        return { label: "Skipped: nothing to run" };

      return ((yield* notesOf(slug))?.stuck ?? 0) >= Acceptance.MAX_STUCK ? Acceptance.STUCK : null;
    });

  /** Start the reviews that one change needs now. False: the thread is gone. */
  const startDue = (
    list: ReadonlyArray<ReviewAgent>,
    threadId: ThreadId,
    { repository: slug }: ReviewAgents.Change,
    asked: boolean,
  ) =>
    Effect.gen(function* () {
      const next = asked ? ReviewAgents.nextAsked : ReviewAgents.next;

      const files = (yield* needsFiles(list, threadId, slug, next))
        ? yield* deps.filesOf(threadId, slug)
        : null;

      // The files took a call to the thread: read again what may have changed meanwhile.
      const author = yield* deps.thread(threadId);

      if (author === null) return;

      const change = ReviewAgents.changesToReview(author).find((item) => item.repository === slug);
      const repository = change === undefined ? null : yield* repositoryOf(change);

      if (change === undefined || repository === null) return;

      for (const agent of list) {
        // The start of the reviewer before this one took calls: the thread can be gone.
        if ((yield* deps.thread(threadId)) === null) return;

        const stored = yield* reviewOf(threadId, agent.id, slug);
        const step = next(agent, stored, change, author, Date.now());

        if (step === "keep" && stored !== null)
          yield* save({
            ...stored,
            head: change.head,
            ...(change.key === "" ? undefined : { change: change.key }),
          });

        if (
          step === "start" &&
          stored !== null &&
          isVerifier(agent) &&
          ReviewAgents.retryOf(stored) === null &&
          stored.head !== change.head
        ) {
          const runs = isRunning(stored, Date.now());

          const between =
            runs || ReviewAgents.mayKeep(stored, change)
              ? yield* deps.changedBetween(
                  threadId,
                  slug,
                  runs ? stored.head : ReviewAgents.ranAt(stored),
                  change.head,
                )
              : null;

          // The call took time: a person can have asked for a new run, a check can have failed, or
          // the thread has a newer commit. Then all of this is looked at again.
          const now = yield* reviewOf(threadId, agent.id, slug);
          const latest = yield* deps.thread(threadId);

          if (now === null || latest === null) return;

          if (
            JSON.stringify(now) !== JSON.stringify(stored) ||
            ReviewAgents.changesToReview(latest).find((item) => item.repository === slug)?.head !==
              change.head
          )
            return yield* deps.later(threadId);

          if (ReviewAgents.nothingNew(between)) {
            // A run on the commit before is as good for this one. Its result is kept when it ends.
            if (runs) continue;

            const kept = ReviewAgents.keepResult(stored, change);

            yield* save(kept);
            // A merge that waits for the result goes on.
            yield* deps.finished(publicOf(kept));
            continue;
          }
        }

        if (step === "start") {
          // It was to run already when its start failed.
          const again = ReviewAgents.retryOf(stored) !== null;
          const reason = again ? null : yield* leftOut(agent, slug, files, asked);

          if (reason === null)
            yield* start(agent, author, change, repository, stored, false, files);
          else yield* skip(agent, author, change, reason);
        }
      }
    });

  /** Kept in the same step as the marks that say it was sent. The thread takes each request once. */
  const keepAsk = (threadId: ThreadId, ask: typeof Ask.Type) =>
    kv.put(Ask, askKey(threadId, ask.request), ask);

  /** Give the thread what it has to hear. What does not get there is sent again later. */
  const sendAsks = (threadId: ThreadId) =>
    Effect.gen(function* () {
      for (const [key, ask] of yield* kv.list(Ask, askKey(threadId))) {
        const author = yield* deps.thread(threadId);

        // Nobody works on the change any more.
        if (author !== null && author.state !== "Resolved")
          yield* deps.ask(threadId, ask.request, ask.text, ask.notice, ask.soon);

        yield* kv.remove(key);
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("findings not sent", cause).pipe(
          Effect.andThen(deps.retry({ id: `ask:${threadId}`, threadId }, ASK_AGAIN_MS)),
        ),
      ),
    );

  /**
   * Send what failed in a run to the thread that made the change, at once: also while other
   * scenarios or reviews still run, and while the thread works. What it cannot get now, `advance` sends later.
   */
  const tellFailures = (id: string) =>
    Effect.gen(function* () {
      const list = yield* agents;
      const stored = yield* storedAt(reviewKey(id));

      if (stored === null) return;

      const { rounds, told = [] } = stored;
      const agent = list.find((item) => item.id === stored.agentId);
      const author = yield* deps.thread(stored.threadId);
      const changes = author === null ? [] : ReviewAgents.changesToReview(author);
      const change = changes.find((item) => item.repository === stored.repository);

      const failed = failedProof(ReviewAgents.seen(stored)).filter(
        (item) => !told.includes(item.id),
      );

      if (
        failed.length === 0 ||
        author === null ||
        change === undefined ||
        agent?.enabled !== true ||
        !agent.fix ||
        !ReviewAgents.canHear(author) ||
        // One run is one round, however many messages it sends.
        (told.length === 0 && rounds >= MAX_REVIEW_ROUNDS)
      )
        return;

      yield* save({
        ...stored,
        asked: stored.head,
        answered: false,
        rounds: told.length === 0 ? rounds + 1 : rounds,
        told: [...told, ...failed.map((item) => item.id)],
      });

      yield* keepAsk(stored.threadId, {
        request: `review:${stored.id}:${stored.starts}:failed:${told.length}`,
        text: ReviewAgents.askText(
          [{ ...stored, proof: failed }],
          change.branch,
          changes.length === 1,
          needsOf(author),
        ),
        notice: `${foundNotice(stored.agentName, failed.length)}${stored.state === "running" ? " The other checks go on." : ""}`,
        soon: true,
      });
      yield* sendAsks(stored.threadId);
    });

  /** Take the next step of every agent on each of one thread's changes. */
  const advance = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const list = yield* agentsNow;
      const first = yield* deps.thread(threadId);

      if (first === null) return;

      yield* sendAsks(threadId);

      const merged = mergedIn(first);

      // One that reads goes on: what it finds is news for the owner after a merge too.
      for (const stored of yield* storedOf(threadId))
        if (
          isProof(stored) &&
          stored.state === "running" &&
          !stored.submitted &&
          merged.includes(stored.repository)
        )
          yield* endMerged(stored);

      for (const stored of yield* storedOf(threadId)) {
        const agent = list.find((item) => item.id === stored.agentId);
        const limit = agent === undefined ? null : ReviewAgents.limitOf(agent);

        if (
          limit !== null &&
          stored.state === "running" &&
          !stored.submitted &&
          ReviewAgents.retryOf(stored) === null
        )
          yield* keepTime(stored, limit);
      }

      // Nothing starts these again: the change is closed, or their agent is off now.
      for (const stored of yield* storedOf(threadId))
        if (
          ReviewAgents.retryOf(stored) !== null &&
          (first.state === "Resolved" ||
            !list.some((agent) => agent.id === stored.agentId && canRun(agent)) ||
            !ReviewAgents.changesToReview(first).some(
              (change) => change.repository === stored.repository,
            ))
        )
          yield* save(notStarted(stored));

      const wanted = wantedKey(threadId);

      const asked =
        first.state !== "Working" && Option.isSome(yield* kv.get(Schema.Boolean, wanted));

      if (asked) yield* kv.remove(wanted);

      yield* Effect.forEach(
        ReviewAgents.changesToReview(first),
        (change) => startDue(agentsFor(list, change.repository), threadId, change, asked),
        { discard: true },
      );

      const author = yield* deps.thread(threadId);
      const changes = author === null ? [] : ReviewAgents.changesToReview(author);

      if (author === null || changes.length === 0) return;

      // The thread gets the findings of all agents at once, so it waits for the slowest one. What
      // the verifier saw fail does not wait (`tellFailures`).
      const now = Date.now();
      const all = yield* storedOf(threadId);

      if (all.some((stored) => isRunning(stored, now))) return;

      const steps = all.flatMap((stored) => {
        const agent = list.find((item) => item.id === stored.agentId);
        const change = changes.find((item) => item.repository === stored.repository);

        return agent === undefined || change === undefined
          ? []
          : [{ stored, step: ReviewAgents.next(agent, stored, change, author, now) }];
      });

      const asks = steps.flatMap(({ stored, step }) => (step === "ask" ? [stored] : []));
      const over = steps.flatMap(({ stored, step }) => (step === "giveUp" ? [stored] : []));

      if (asks.length > 0) {
        yield* Effect.forEach(
          asks,
          (stored) =>
            save({ ...stored, asked: stored.head, answered: false, rounds: stored.rounds + 1 }),
          { discard: true },
        );

        const shown = asks.map(ReviewAgents.seen);
        const count = shown.reduce((sum, stored) => sum + openProblems(stored), 0);

        yield* keepAsk(threadId, {
          request: `review:${asks.map((stored) => `${stored.agentId}.${stored.starts}${changes.length > 1 ? `.${stored.repository}` : ""}`).join(":")}`,
          text: ReviewAgents.askText(
            shown,
            changes[0]?.branch ?? "",
            changes.length === 1,
            needsOf(author),
          ),
          notice: foundNotice(asks.map((stored) => stored.agentName).join(" and "), count),
          soon: false,
        });
        yield* sendAsks(threadId);

        return;
      }

      if (over.length > 0) {
        yield* Effect.forEach(over, (stored) => save({ ...stored, gaveUp: true }), {
          discard: true,
        });
        yield* deps.waitForOwner(
          threadId,
          `${over.map((stored) => stored.agentName).join(" and ")}: problems are still open after ${MAX_REVIEW_ROUNDS} attempts at repairing them. Look at them on the change, then merge it as it is or tell your agent what to do.`,
        );
      }
    });

  return {
    agents,

    /** For the owner, who may have merged a file just now. */
    agentsNow,

    /**
     * Add an agent, or replace the one with its id. Null: there are too many. One that a file makes
     * can only be turned off and on here.
     */
    saveAgent: (agent: ReviewAgent) =>
      Effect.gen(function* () {
        if ((yield* deps.files.list).some(({ id }) => id === agent.id)) {
          yield* deps.files.turn(agent.id, agent.enabled);

          return yield* agents;
        }

        const before = yield* own;

        // The settings give nobody a shell: only a file does, which came in with a merge.
        const {
          kind: _kind,
          file: _file,
          minutes: _minutes,
          modelName: _modelName,
          problem: _problem,
          repository: _repository,
          shell: _shell,
          otherVendor,
          ...rest
        } = agent;

        const old = before.find((item) => item.id === agent.id);

        // A client that does not know the field leaves it out, and a picked model ends it.
        const given: ReviewAgent =
          agent.model === null && (otherVendor ?? old?.otherVendor) === true
            ? { ...rest, otherVendor: true }
            : rest;

        if (
          old === undefined &&
          before.filter((item) => !isVerifier(item)).length >= MAX_REVIEW_AGENTS
        )
          return null;

        // What an agent may do comes with its kind, so no save changes it.
        const next: ReviewAgent = old?.kind === undefined ? given : { ...given, kind: old.kind };

        const after =
          old === undefined
            ? [...before, next]
            : before.map((item) => (item.id === agent.id ? next : item));

        yield* kv.put(Agents, AGENTS, after);

        return yield* withFiles(after);
      }),

    deleteAgent: (id: string) =>
      Effect.gen(function* () {
        const after = (yield* own).filter((agent) => agent.id !== id || agent.id === VERIFIER.id);

        yield* kv.put(Agents, AGENTS, after);

        return yield* withFiles(after);
      }),

    /** What is known about running each repository of the project. */
    runNotes: deps.repositories.pipe(
      Effect.flatMap(
        Effect.forEach(({ slug }) =>
          notesOf(slug).pipe(
            Effect.map((notes): RunNotes => ({
              repository: slug,
              text: notes?.text ?? "",
              byOwner: notes?.byOwner ?? false,
              updatedAt: notes?.updatedAt ?? 0,
            })),
          ),
        ),
      ),
    ),

    /** The owner says how to run a repository; an empty text lets the verifier find out again. */
    saveRunNotes: (repository: string, text: string) =>
      kv.put(StoredNotes, notesKey(repository), {
        repository,
        text: text.trim().slice(0, RUN_NOTES_LIMIT),
        byOwner: text.trim() !== "",
        updatedAt: Date.now(),
        stuck: 0,
      }),

    /**
     * The reviews of a thread's changes, or all of the project. For a reviewer's thread: those of the
     * change that it reads, its own among them, which say whose change it is.
     */
    list: (thread: ThreadId | null) =>
      Effect.gen(function* () {
        const read = thread === null ? null : yield* ofReviewer(thread);
        const all = yield* storedOf(read === null ? thread : read.threadId);

        return all.map(publicOf).toSorted((a, b) => a.startedAt - b.startedAt);
      }),

    /** The reviews of the changes of these threads. */
    ofThreads: (ids: ReadonlyArray<ThreadId>) =>
      Effect.forEach(ids, storedOf, { concurrency: 8 }).pipe(
        Effect.map((all) =>
          all
            .flat()
            .map(publicOf)
            .toSorted((a, b) => a.startedAt - b.startedAt),
        ),
      ),

    advance,

    /** A turn of a reviewer ended: what its container cost goes to the run that it was for. */
    charge: ({ containerUsd: usd, startedAt, threadId }: Run) =>
      Effect.gen(function* () {
        const stored = usd === undefined ? null : yield* ofReviewer(threadId);

        if (stored === null || usd === undefined) return;

        const { runs = [], ...now } = stored;
        const more = { containerUsd: (now.containerUsd ?? 0) + usd };

        // A run that was stopped for newer work can end after the next one began.
        if (wasBy(now, startedAt)) return yield* save({ ...stored, ...more });

        const index = runs.findLastIndex((run) => wasBy(run, startedAt));
        const run = runs[index];

        if (run !== undefined)
          yield* save({
            ...stored,
            runs: runs.with(index, { ...run, containerUsd: (run.containerUsd ?? 0) + usd }),
          });
      }),

    /**
     * What the review agents say about a merge with no person: still at work (also when the
     * next round has not started yet), a reason not to merge, or nothing.
     */
    standing: (threadId: ThreadId, repository: string) =>
      Effect.gen(function* () {
        const author = yield* deps.thread(threadId);

        const change =
          author === null
            ? undefined
            : ReviewAgents.changesToReview(author).find((item) => item.repository === repository);

        if (author === null || change === undefined)
          return { running: false, problem: null, finding: null, proved: false };

        const now = Date.now();

        const all = (yield* storedOf(threadId))
          .filter((stored) => stored.repository.toLowerCase() === repository.toLowerCase())
          .map(ReviewAgents.seen);

        const list = agentsFor(yield* agentsNow, repository);

        const steps = list.map((agent) =>
          ReviewAgents.next(
            agent,
            all.find((stored) => stored.agentId === agent.id) ?? null,
            change,
            author,
            now,
          ),
        );

        const running =
          steps.some((step) => step !== "wait") || all.some((stored) => isRunning(stored, now));

        // While others work, only what was found in exactly this commit is known to be open.
        const wrong = all.find(
          (stored) =>
            openProblems(stored) > 0 &&
            (!running ||
              (stored.head === change.head &&
                (stored.failing === true || !isRunning(stored, now)))),
        );

        const finding =
          wrong === undefined
            ? null
            : failedProof(wrong).length > 0
              ? `${wrong.agentName} saw this fail: ${failedProof(wrong)[0]?.title ?? ""}`
              : `A review found a problem of high severity: ${openHigh(wrong)[0]?.title ?? ""}`;

        if (running) {
          // An agent that came after the thread's last turn: nothing else would start it.
          if (steps.includes("start") && !all.some((stored) => isRunning(stored, now)))
            yield* deps.later(threadId);

          return { running, problem: null, finding, proved: false };
        }

        if (finding !== null) return { running, problem: finding, finding, proved: false };

        const failed = all.find(
          (stored) => stored.state === "failed" || stored.state === "running",
        );

        // The old proof of an agent that is off or gone would hold the change, and nobody can renew it.
        const provers = list.filter((agent) => canRun(agent) && isVerifier(agent));

        const counted =
          provers.length === 0
            ? all
            : all.filter((stored) => provers.some((agent) => agent.id === stored.agentId));

        // Without this, one wrong letter in a file would take its check away.
        const broken = list.find((agent) => agent.enabled && agent.problem !== undefined);

        return {
          running,
          finding,
          problem:
            failed !== undefined
              ? `The review "${failed.agentName}" did not finish.`
              : broken === undefined
                ? null
                : `The agent file ${broken.file} cannot be used: ${broken.problem}`,
          proved: proofState(counted, change, now) === "passed",
        };
      }),

    /**
     * The owner asks for a review now, with one agent or with those that read the change. Only
     * agents that are on can be asked.
     * A string is why there is none.
     */
    startNow: (threadId: ThreadId, agentId: string | null) =>
      Effect.gen(function* () {
        const author = yield* deps.thread(threadId);
        const changes = author === null ? [] : ReviewAgents.changesToReview(author);

        if (author === null || changes.length === 0)
          return "This thread has no open change to review yet.";

        const wanted = (yield* agentsNow).filter(
          (agent) =>
            canRun(agent) && (agentId === null ? !isVerifier(agent) : agent.id === agentId),
        );

        if (wanted.length === 0)
          return "This review agent is off. Ask in the project chat to turn it on.";

        for (const change of changes) {
          const repository = yield* repositoryOf(change);

          if (repository === null) return `${change.repository} is not in this project any more.`;

          for (const agent of agentsFor(wanted, change.repository)) {
            const stored = yield* reviewOf(threadId, agent.id, change.repository);

            if (stored === null || !isRunning(stored, Date.now()))
              yield* start(agent, author, change, repository, stored, true, null);
          }
        }

        return null;
      }),

    /**
     * An agent asks for a review of a thread's change, with every agent that is on. Unlike the
     * owner's press, it gives no new rounds, so an agent cannot keep the loop going.
     */
    request: (threadId: ThreadId): Effect.Effect<Requested, never, RuntimeContext> =>
      Effect.gen(function* () {
        const author = yield* deps.thread(threadId);
        const on = (yield* agents).filter(canRun);

        if (on.length === 0) return no("This project has no review agent on, so no review runs.");

        if (author === null) return no("The thread of this change is gone.");

        if (author.state === "Landing" || author.state === "Resolved")
          return no("The change is merging, or its thread is resolved.");

        // Its last commits are known only when the turn ends.
        if (author.state === "Working") {
          yield* kv.put(Schema.Boolean, wantedKey(threadId), true);

          return { starts: "later" };
        }

        if (ReviewAgents.changesToReview(author).length === 0)
          return no("This thread has no open change to review yet.");

        yield* kv.put(Schema.Boolean, wantedKey(threadId), true);
        yield* advance(threadId);

        return { starts: "now" };
      }),

    /** The owner closes a finding or opens it again. Null: there is no such finding. */
    setFinding: (
      threadId: ThreadId,
      reviewId: string,
      findingId: string,
      status: Exclude<Finding["status"], "fixed">,
    ) =>
      Effect.gen(function* () {
        const stored = (yield* storedOf(threadId)).find((item) => item.id === reviewId);

        if (stored === undefined || !stored.findings.some((item) => item.id === findingId))
          return null;

        const after: ReviewAgents.Stored = {
          ...stored,
          findings: stored.findings.map((item) =>
            item.id === findingId ? { ...item, status, note: null } : item,
          ),
        };

        yield* save(after);
        yield* deps.later(threadId);

        if ((yield* storedOf(threadId)).every((item) => openProblems(item) === 0))
          yield* deps.noProblems(threadId);

        return publicOf(after);
      }),

    /** A reviewer's result, for the commit `head`. A string is why it was not taken. */
    submit: (reviewer: string, result: ReviewAgents.Result, head?: string) =>
      Effect.gen(function* () {
        const stored = yield* ofReviewer(reviewer);

        if (stored === null) return "This thread has no review to report on.";

        if (head !== undefined && head !== stored.head) return otherCommit(head, stored.head);

        if (stored.submitted) return "The result of this review is saved already.";

        const problem = ReviewAgents.submissionProblem(stored, result);

        if (problem !== null) return problem;

        // A review that failed first (a sign-in, for example) has a result after all.
        const next = ReviewAgents.settle(
          { ...ReviewAgents.submit(stored, result), state: "running" },
          null,
          Date.now(),
        );

        // The review ends here and not with the reviewer's turn: people and the thread wait for it.
        yield* save(next);
        yield* tellFailures(next.id).pipe(
          Effect.catchCause((cause) => Effect.logWarning("failures not sent", cause)),
        );
        yield* (
          deps
            .tell(
              stored.reviewerId,
              ReviewAgents.resultText(stored, next),
              // The change's card has all of them.
              (result.proof === undefined ? [] : (next.proof ?? []))
                .flatMap((item) => item.shots)
                .slice(0, MAX_ATTACHMENTS),
            )
            // The result is saved: a chat that does not show it is no reason to refuse it.
            .pipe(Effect.catchCause((cause) => Effect.logWarning("review not shown", cause)))
        );

        // A smaller check says nothing about how the app runs.
        if (result.proof !== undefined && result.notRun !== true)
          yield* learn(stored.repository, result);

        yield* deps
          .finished(publicOf(next))
          .pipe(Effect.catchCause((cause) => Effect.logWarning("review end not told", cause)));
        yield* deps.later(stored.threadId);

        return null;
      }),

    /** The verifier saw a scenario fail, and goes on with the others. A string is why it was not taken. */
    failed: (reviewer: string, proof: Proof, head?: string) =>
      Effect.gen(function* () {
        const stored = yield* ofReviewer(reviewer);

        if (stored === null) return "This thread has no review to report on.";

        if (head !== undefined && head !== stored.head) return otherCommit(head, stored.head);

        if (stored.submitted) return "The result of this review is saved already.";

        yield* save({
          ...stored,
          early: [...(stored.early ?? []).filter((item) => item.id !== proof.id), proof],
        });
        yield* tellFailures(stored.id).pipe(
          Effect.catchCause((cause) => Effect.logWarning("failure not sent", cause)),
        );

        return null;
      }),

    /** The thread that made a change changed itself. */
    authorChanged: (previous: ThreadSummary | null, next: ThreadSummary) =>
      Effect.gen(function* () {
        if (next.kind !== "worker") return;

        const before = mergedIn(previous);

        // `advance` ends the verifier's run.
        if (mergedIn(next).some((repository) => !before.includes(repository)))
          yield* deps.later(next.id);

        const changes = ReviewAgents.changesToReview(next);

        if (changes.length === 0) return;

        const stopped = previous?.state === "Working" && next.state !== "Working";

        if (stopped)
          for (const stored of yield* storedOf(next.id))
            if (stored.asked !== null && !stored.answered)
              yield* save({ ...stored, answered: true });

        const was = previous === null ? [] : ReviewAgents.changesToReview(previous);
        const moved = changes.some((change) => !was.some((item) => item.head === change.head));

        if (stopped || previous?.state !== next.state || moved) yield* deps.later(next.id);
      }),

    /** The thread of a reviewer, which is in no thread list. */
    /** The thread whose change this reviewer reads, or null. */
    reviewed: (id: string) => ofReviewer(id).pipe(Effect.map((stored) => stored?.threadId ?? null)),

    reviewer: (id: string) =>
      kv.get(ThreadSummary, reviewerKey(id)).pipe(Effect.map(Option.getOrNull)),

    /** The change that this thread runs, with the commit it checks; null when it only reads. */
    runBy: (id: string) =>
      ofReviewer(id).pipe(
        Effect.map((stored) =>
          stored === null || !isProof(stored)
            ? null
            : { change: `${stored.threadId}:${stored.repository}`, head: stored.head },
        ),
      ),

    /**
     * A reviewer's thread changed: a turn that ends with no result ends the review. `round` is the
     * newest round that the thread got a message for (`ReviewAgents.roundOf`), and null when it has more to do.
     */
    reviewerChanged: (next: ThreadSummary, round?: number | null) =>
      Effect.gen(function* () {
        const previous = yield* kv
          .get(ThreadSummary, reviewerKey(next.id))
          .pipe(Effect.map(Option.getOrNull));

        if (previous !== null && previous.updatedAt > next.updatedAt) return;

        yield* kv.put(ThreadSummary, reviewerKey(next.id), next);

        const stored = yield* ofReviewer(next.id);

        if (stored === null || next.state === "Working") return;

        // `submit` ended it. Looked at once more, in case the server stopped just after that.
        if (stored.state !== "running")
          return stored.submitted ? yield* deps.later(stored.threadId) : undefined;

        // The end of an older round, which a new one replaced: that one has not begun yet.
        if (round !== undefined && round !== stored.starts) return;

        if (!stored.submitted && previous?.state !== "Working") return;

        const settled = ReviewAgents.settle(stored, next.waitingReason, Date.now());

        yield* save(settled);
        yield* deps.finished(publicOf(settled));
        yield* deps.later(stored.threadId);
      }),

    /** What the context of a reviewer needs: its agent and the commit it reads. */
    contextOf: (reviewer: string) =>
      Effect.gen(function* () {
        const stored = yield* ofReviewer(reviewer);

        if (stored === null) return null;

        const agent = (yield* agents).find((item) => item.id === stored.agentId);
        const author = yield* deps.thread(stored.threadId);

        const change =
          author === null
            ? undefined
            : ReviewAgents.changesToReview(author).find(
                (item) => item.repository === stored.repository,
              );

        const repository = change === undefined ? null : yield* repositoryOf(change);

        if (agent === undefined || change === undefined || repository === null) return null;

        const target: ReviewAgents.Target = {
          repository,
          threadId: stored.threadId,
          branch: change.branch,
          pull: change.pull,
          head: stored.head,
          previous: null,
          runs: isVerifier(agent),
          ...(agent.shell === true ? { shell: true } : undefined),
        };

        return { agent, target };
      }),

    /** Remove the reviews and reviewer threads of one thread, or of the whole project. */
    drop: (thread: ThreadId | null) =>
      (thread === null ? Effect.void : kv.remove(wantedKey(thread))).pipe(
        Effect.andThen(storedOf(thread)),
        Effect.flatMap((all) =>
          Effect.forEach(
            all,
            (stored) =>
              Effect.gen(function* () {
                yield* kv.remove(reviewKey(stored.id));

                for (const [key] of yield* kv.list(Ask, askKey(stored.threadId)))
                  yield* kv.remove(key);

                yield* kv.remove(commentKey(stored.id));
                yield* kv.remove(reviewOfKey(stored.reviewerId));
                yield* kv.remove(reviewerKey(stored.reviewerId));
                yield* deps
                  .erase(stored.reviewerId)
                  .pipe(
                    Effect.catchCause((cause) => Effect.logWarning("reviewer not erased", cause)),
                  );
              }),
            { concurrency: 4, discard: true },
          ),
        ),
      ),
  };
};
