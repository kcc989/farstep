import type { ModelChoice, Provider } from "@farstep/contract/Credential";
import {
  DEFAULT_EXPLAIN,
  Explanation,
  ExplainSettings,
  isExplaining,
  isLarge,
} from "@farstep/contract/Explain";
import { ThreadId } from "@farstep/contract/Ids";
import type { Repository } from "@farstep/contract/Project";
import type { DiffFile } from "@farstep/contract/Review";
import type { ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { request, ROLE } from "./ExplainRole.ts";
import type * as Kv from "./Kv.ts";
import { type Change, changesToReview, type Target } from "./ReviewAgents.ts";
import * as WorkTree from "./WorkTree.ts";

/**
 * The explanations of one project's changes: one record for each thread and repository, with
 * the thread that writes the page (the guide). A large change gets one page by itself, once.
 * A later commit makes the page old and starts nothing: a new page is the owner's choice,
 * because each one costs tokens.
 */

const Stored = Schema.Struct({
  ...Explanation.fields,
  /** The page of this run was saved. */
  submitted: Schema.Boolean,
  /** Counts the starts, so each one has its own message id. */
  starts: Schema.Number,
});

type Stored = typeof Stored.Type;

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly thread: (id: ThreadId) => Effect.Effect<ThreadSummary | null, never, RuntimeContext>;
  readonly repositories: Effect.Effect<ReadonlyArray<Repository>, never, RuntimeContext>;
  readonly newThreadId: () => ThreadId;
  /** Make the guide's thread, or find it. */
  readonly open: (
    id: ThreadId,
    title: string,
  ) => Effect.Effect<ThreadSummary, never, RuntimeContext>;
  readonly send: (
    guide: ThreadId,
    model: ModelChoice | null,
    target: Target,
    text: string,
    requestId: string,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** What the owner first asked of a thread. */
  readonly taskOf: (thread: ThreadId) => Effect.Effect<string | null, never, RuntimeContext>;
  /** The files of a thread's change, or null when they cannot be read. */
  readonly diffOf: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<ReadonlyArray<DiffFile> | null, never, RuntimeContext>;
  /** Review agents still work on the change, so its code can change again. */
  readonly inReview: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly erase: (guide: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
}

/**
 * A page needs reading and copying more than deep thought, and a large model costs a hundred
 * times more for it. So with no choice of the owner, a small model of the same account writes it.
 */
export const EXPLAIN_MODELS: Partial<Record<Provider, string>> = {
  "openrouter-key": "deepseek/deepseek-v4.1-flash-1214",
  "anthropic-key": "claude-haiku-5-5",
  "claude-subscription": "claude-haiku-5-5",
  "codex-subscription": "gpt-6-luna",
};

/** The model that writes a page: the owner's choice, or the small one of the threads' account. */
export const modelFor = (
  chosen: ModelChoice | null,
  threads: ModelChoice | null,
  accounts: ReadonlyArray<{ readonly id: string; readonly provider: Provider }>,
): ModelChoice | null => {
  if (chosen !== null || threads === null) return chosen ?? threads;

  const provider = accounts.find((item) => item.id === threads.credentialId)?.provider;
  const small = provider === undefined ? undefined : EXPLAIN_MODELS[provider];

  return small === undefined ? threads : { ...threads, model: small };
};

const SETTINGS = "explain-settings";

const PREFIX = "explain:";

const keyOf = (thread: string, repository: string) =>
  `${PREFIX}${thread}:${repository.toLowerCase()}`;

/** Which record a guide's thread works for. */
const guideKey = (id: string) => `explain-of:${id}`;

/** The commit at which a change was too small, so it is not measured twice. */
const SMALL = "explain-small:";

const smallKey = (thread: string, repository: string) =>
  `${SMALL}${thread}:${repository.toLowerCase()}`;

const publicOf = ({ submitted: _submitted, starts: _starts, ...item }: Stored): Explanation => item;

/** A change is explained by itself only when its thread is done with it for now. */
const SETTLED: ReadonlyArray<ThreadSummary["state"]> = ["ReadyForReview", "Idle"];

const targetOf = (author: ThreadSummary, change: Change, repository: Repository): Target => ({
  repository,
  threadId: author.id,
  branch: change.branch,
  pull: change.pull,
  head: change.head,
  previous: null,
  explains: true,
});

export const make = (deps: Deps) => {
  const { kv } = deps;

  const settings = kv
    .get(ExplainSettings, SETTINGS)
    .pipe(Effect.map(Option.getOrElse(() => DEFAULT_EXPLAIN)));

  const storedAt = (key: string) => kv.get(Stored, key).pipe(Effect.map(Option.getOrNull));

  const save = (stored: Stored) =>
    kv.put(Stored, keyOf(stored.threadId, stored.repository), stored);

  const storedOf = (thread: string | null) =>
    kv
      .list(Stored, thread === null ? PREFIX : `${PREFIX}${thread}:`)
      .pipe(Effect.map((rows) => rows.map(([, stored]) => stored)));

  const ofGuide = (guide: string) =>
    kv
      .get(Schema.String, guideKey(guide))
      .pipe(
        Effect.flatMap((key) => (Option.isNone(key) ? Effect.succeed(null) : storedAt(key.value))),
      );

  const repositoryOf = (slug: string) =>
    deps.repositories.pipe(
      Effect.map(
        (all) => all.find((repo) => repo.slug.toLowerCase() === slug.toLowerCase()) ?? null,
      ),
    );

  /** Start the guide on the newest commit. The record says "running" before any call. */
  const start = (author: ThreadSummary, change: Change, repository: Repository) =>
    Effect.gen(function* () {
      const key = keyOf(author.id, change.repository);
      const before = yield* storedAt(key);

      const stored: Stored = {
        threadId: author.id,
        repository: change.repository,
        guideId: before?.guideId ?? deps.newThreadId(),
        head: change.head,
        state: "running",
        problem: null,
        page: before?.page ?? null,
        startedAt: Date.now(),
        submitted: false,
        starts: (before?.starts ?? 0) + 1,
      };

      yield* save(stored);
      yield* kv.put(Schema.String, guideKey(stored.guideId), key);

      // The thread can be deleted meanwhile, and its page with it: then nothing starts.
      const gone = storedAt(key).pipe(Effect.map((now) => now === null));

      yield* Effect.gen(function* () {
        yield* deps.open(stored.guideId, `Explain: ${author.title}`);

        const text = request({
          title: author.title,
          threadId: author.id,
          repository: change.repository,
          head: change.head,
          dir: WorkTree.placesOf([repository])[0]?.dir ?? "repo",
          task: yield* deps.taskOf(author.id),
          report: author.report?.summary ?? null,
          again: stored.page !== null,
        });

        if (yield* gone) return yield* deps.erase(stored.guideId);

        yield* deps.send(
          stored.guideId,
          (yield* settings).model,
          targetOf(author, change, repository),
          text,
          `explain:${stored.guideId}:${stored.starts}`,
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("explanation not started", cause).pipe(
            Effect.andThen(gone),
            Effect.flatMap((isGone) =>
              isGone
                ? Effect.void
                : save({ ...stored, state: "failed", problem: "The agent could not start." }),
            ),
          ),
        ),
      );
    });

  return {
    settings,

    saveSettings: (next: ExplainSettings) =>
      kv.put(ExplainSettings, SETTINGS, next).pipe(Effect.as(next)),

    list: (thread: ThreadId | null) =>
      storedOf(thread).pipe(Effect.map((all) => all.map(publicOf))),

    /** Give each large change of a thread that is done with it its first page. */
    advance: (threadId: ThreadId) =>
      Effect.gen(function* () {
        if (!(yield* settings).auto) return;

        const seen = yield* deps.thread(threadId);

        for (const { repository: slug, head } of seen === null ? [] : changesToReview(seen)) {
          if ((yield* storedAt(keyOf(threadId, slug))) !== null) continue;

          const small = yield* kv.get(Schema.String, smallKey(threadId, slug));

          if (Option.getOrNull(small) === head || (yield* deps.inReview(threadId, slug))) continue;

          const files = yield* deps.diffOf(threadId, slug);

          if (files === null) continue;

          if (!isLarge(files)) {
            yield* kv.put(Schema.String, smallKey(threadId, slug), head);
            continue;
          }

          // The calls above took time: read again what may have changed meanwhile.
          const author = yield* deps.thread(threadId);
          const repository = yield* repositoryOf(slug);

          const change =
            author === null
              ? undefined
              : changesToReview(author).find((item) => item.repository === slug);

          if (
            author !== null &&
            change?.head === head &&
            repository !== null &&
            SETTLED.includes(author.state) &&
            (yield* storedAt(keyOf(threadId, slug))) === null
          )
            yield* start(author, change, repository);
        }
      }),

    /** The owner asks for a page, of any size of change. A string is why there is none. */
    startNow: (threadId: ThreadId, slug: string | null) =>
      Effect.gen(function* () {
        const author = yield* deps.thread(threadId);

        const change = (author === null ? [] : changesToReview(author)).find(
          (item) => slug === null || item.repository === slug,
        );

        if (author === null || change === undefined)
          return "This thread has no open change to explain. Ask in its chat for a page instead.";

        const repository = yield* repositoryOf(change.repository);

        if (repository === null) return `${change.repository} is not in this project any more.`;

        const before = yield* storedAt(keyOf(threadId, change.repository));

        if (before === null || !isExplaining(before, Date.now()))
          yield* start(author, change, repository);

        return null;
      }),

    /** What a message to a guide needs: its role, model and the commit that it reads. */
    contextOf: (guide: string) =>
      Effect.gen(function* () {
        const stored = yield* ofGuide(guide);
        const author = stored === null ? null : yield* deps.thread(stored.threadId);

        const change =
          stored === null || author === null
            ? undefined
            : changesToReview(author).find((item) => item.repository === stored.repository);

        const repository = change === undefined ? null : yield* repositoryOf(change.repository);

        return stored === null || author === null || change === undefined || repository === null
          ? null
          : {
              role: ROLE,
              model: (yield* settings).model,
              target: { ...targetOf(author, change, repository), head: stored.head },
            };
      }),

    explains: (thread: string) => ofGuide(thread).pipe(Effect.map((stored) => stored !== null)),

    /** A guide saved its page. */
    saved: (guide: string, page: NonNullable<Explanation["page"]>) =>
      Effect.gen(function* () {
        const stored = yield* ofGuide(guide);

        if (stored !== null) yield* save({ ...stored, page, submitted: true });
      }),

    /** The change that a page explains, when it is the page of one. */
    ofPage: (artifactId: string) =>
      Effect.gen(function* () {
        const stored = (yield* storedOf(null)).find((item) => item.page?.artifactId === artifactId);

        if (stored === undefined) return null;

        const author = yield* deps.thread(stored.threadId);

        const change = (author === null ? [] : changesToReview(author)).find(
          (item) => item.repository === stored.repository,
        );

        return {
          threadId: stored.threadId,
          repository: stored.repository,
          old: change !== undefined && change.head !== stored.page?.head,
          running: isExplaining(stored, Date.now()),
        };
      }),

    /** A guide's thread changed: with the end of its turn, the work on the page ends. */
    guideChanged: (previous: ThreadSummary | null, next: ThreadSummary) =>
      Effect.gen(function* () {
        const stored = yield* ofGuide(next.id);

        if (stored === null || stored.state !== "running" || next.state === "Working") return;

        // The summary of a thread that waits for its first turn is no end.
        if (!stored.submitted && previous?.state !== "Working") return;

        yield* save(
          stored.submitted
            ? { ...stored, state: "done" }
            : {
                ...stored,
                state: "failed",
                problem: next.waitingReason ?? "The agent stopped before it made the page.",
              },
        );
      }),

    /** Remove the records and guides of one thread, or of the whole project. The pages stay. */
    drop: (thread: ThreadId | null) =>
      Effect.gen(function* () {
        for (const [key] of yield* kv.list(
          Schema.String,
          thread === null ? SMALL : `${SMALL}${thread}:`,
        ))
          yield* kv.remove(key);

        yield* Effect.forEach(
          yield* storedOf(thread),
          (stored) =>
            Effect.gen(function* () {
              yield* kv.remove(keyOf(stored.threadId, stored.repository));
              yield* kv.remove(guideKey(stored.guideId));
              yield* deps
                .erase(stored.guideId)
                .pipe(Effect.catchCause((cause) => Effect.logWarning("guide not erased", cause)));
            }),
          { concurrency: 4, discard: true },
        );
      }),
  };
};
