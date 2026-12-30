import {
  ARTIFACT_VERSION_LIMIT,
  ArtifactId,
  ArtifactSummary,
  ArtifactVersion,
} from "@farstep/contract/Artifact";
import type { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Author } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { plainPage } from "./Documents.ts";
import type * as Kv from "./Kv.ts";
import type { ArtifactBlock } from "./Artifacts.ts";

/** A version to keep, before it has its number and time. */
interface NewVersion {
  readonly title: string;
  readonly tools: ArtifactSummary["tools"];
  readonly html: string;
  readonly markdown?: string | undefined;
  readonly threadId: ThreadId;
  readonly edited?: ArtifactVersion["edited"] | undefined;
}

/**
 * A project's artifacts in its Durable Object storage: one summary per
 * artifact (`art:<id>`) and one record per version (`artv:<id>:<000001>`).
 */

type Store = Effect.Success<typeof Kv.make>;

const summaryKey = (id: string) => `art:${id}`;

const versionPrefix = (id: string) => `artv:${id}:`;

const versionKey = (id: string, version: number) =>
  `${versionPrefix(id)}${String(version).padStart(6, "0")}`;

export const make = (kv: Pick<Store, "get" | "put" | "list" | "remove">) => {
  const list = kv
    .list(ArtifactSummary, "art:")
    .pipe(Effect.map((rows) => rows.map(([, summary]) => summary)));

  const summary = (id: string) =>
    kv.get(ArtifactSummary, summaryKey(id)).pipe(Effect.map(Option.getOrNull));

  const versions = (id: string) =>
    kv
      .list(ArtifactVersion, versionPrefix(id))
      .pipe(Effect.map((rows) => rows.map(([, version]) => version)));

  /** One version (the latest for null), with the version numbers kept. The project adds the tools. */
  const view = (id: ArtifactId, version: number | null) =>
    Effect.gen(function* () {
      const head = yield* summary(id);

      if (head === null) return null;

      const wanted = version ?? head.version;
      const current = yield* kv.get(ArtifactVersion, versionKey(id, wanted));

      if (Option.isNone(current)) return null;

      // As `add` keeps them. The records hold the whole text of each version, so none is read.
      const oldest = Math.max(1, head.version - ARTIFACT_VERSION_LIMIT + 1);

      return {
        summary: head,
        current:
          current.value.markdown === undefined
            ? current.value
            : { ...current.value, html: plainPage(current.value.title, current.value.markdown) },
        versions: Array.from({ length: head.version - oldest + 1 }, (_, index) => oldest + index),
      };
    });

  /** Keep a version after the latest one. The oldest goes when there are too many. */
  const add = (id: string, projectId: ProjectId, head: ArtifactSummary | null, next: NewVersion) =>
    Effect.gen(function* () {
      const now = Date.now();
      const version = (head?.version ?? 0) + 1;

      const kept: ArtifactSummary = {
        id: ArtifactId.make(id),
        projectId,
        title: next.title,
        ...(next.markdown === undefined ? undefined : { format: "markdown" as const }),
        tools: next.tools,
        version,
        threadId: next.threadId,
        createdAt: head?.createdAt ?? now,
        updatedAt: now,
      };

      yield* kv.put(ArtifactVersion, versionKey(id, version), {
        artifactId: kept.id,
        version,
        title: next.title,
        html: next.html,
        ...(next.markdown === undefined ? undefined : { markdown: next.markdown }),
        threadId: next.threadId,
        ...(next.edited === undefined ? undefined : { edited: next.edited }),
        at: now,
      });

      yield* kv.put(ArtifactSummary, summaryKey(id), kept);

      const stale = version - ARTIFACT_VERSION_LIMIT;

      if (stale >= 1) yield* kv.remove(versionKey(id, stale));

      return kept;
    });

  /**
   * Save a new version. A page equal to the latest is not saved again, so a
   * resumed turn that repeats its message makes no new version.
   */
  const save = (block: ArtifactBlock, projectId: ProjectId, threadId: ThreadId) =>
    Effect.gen(function* () {
      const head = yield* summary(block.id);

      if (head !== null) {
        const latest = yield* kv.get(ArtifactVersion, versionKey(block.id, head.version));

        if (
          Option.isSome(latest) &&
          latest.value.html === block.html &&
          latest.value.markdown === block.markdown &&
          latest.value.title === block.title &&
          JSON.stringify(head.tools) === JSON.stringify(block.tools)
        )
          return { summary: head, created: false, changed: false };
      }

      const next = yield* add(block.id, projectId, head, { ...block, threadId });

      return { summary: next, created: head === null, changed: true };
    });

  /**
   * A person's edit of a document. `base` is the version that they edited: when it is not the
   * latest any more nothing is saved, so that they see the newer text first. The document stays
   * with the thread that wrote it, which gets the comments.
   */
  const edit = (id: string, markdown: string, base: number, author: Author | undefined) =>
    Effect.gen(function* () {
      const head = yield* summary(id);

      if (head === null || head.format !== "markdown") return null;

      if (head.version !== base) return { saved: false, summary: head };

      const latest = yield* kv.get(ArtifactVersion, versionKey(id, head.version));

      if (Option.isSome(latest) && latest.value.markdown === markdown)
        return { saved: true, summary: head };

      const next = yield* add(id, head.projectId, head, {
        title: head.title,
        tools: [],
        html: "",
        markdown,
        threadId: head.threadId,
        edited: author === undefined ? {} : { author },
      });

      return { saved: true, summary: next };
    });

  const remove = (id: string) =>
    Effect.gen(function* () {
      for (const item of yield* versions(id)) yield* kv.remove(versionKey(id, item.version));

      yield* kv.remove(summaryKey(id));
    });

  return { list, summary, view, save, edit, remove };
};

export type ArtifactStore = ReturnType<typeof make>;
