import {
  ARTIFACT_VERSION_LIMIT,
  ArtifactId,
  ArtifactSummary,
  ArtifactVersion,
} from "@farstep/contract/Artifact";
import type { ProjectId, ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Kv from "./Kv.ts";
import type { ArtifactBlock } from "./Artifacts.ts";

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

      const kept = yield* kv.list(ArtifactVersion, versionPrefix(id));

      return {
        summary: head,
        current: current.value,
        versions: kept.map(([, item]) => item.version),
      };
    });

  /**
   * Save a new version. A page equal to the latest is not saved again, so a
   * resumed turn that repeats its message makes no new version.
   */
  const save = (block: ArtifactBlock, projectId: ProjectId, threadId: ThreadId) =>
    Effect.gen(function* () {
      const now = Date.now();
      const head = yield* summary(block.id);

      if (head !== null) {
        const latest = yield* kv.get(ArtifactVersion, versionKey(block.id, head.version));

        if (
          Option.isSome(latest) &&
          latest.value.html === block.html &&
          latest.value.title === block.title &&
          latest.value.format === block.format &&
          JSON.stringify(head.tools) === JSON.stringify(block.tools)
        )
          return { summary: head, created: false, changed: false };
      }

      const version = (head?.version ?? 0) + 1;

      const next: ArtifactSummary = {
        id: ArtifactId.make(block.id),
        projectId,
        title: block.title,
        format: block.format,
        tools: block.tools,
        version,
        threadId,
        createdAt: head?.createdAt ?? now,
        updatedAt: now,
      };

      yield* kv.put(ArtifactVersion, versionKey(block.id, version), {
        artifactId: next.id,
        version,
        title: block.title,
        html: block.html,
        format: block.format,
        threadId,
        author: "agent",
        at: now,
      });

      yield* kv.put(ArtifactSummary, summaryKey(block.id), next);

      const stale = version - ARTIFACT_VERSION_LIMIT;

      if (stale >= 1) yield* kv.remove(versionKey(block.id, stale));

      return { summary: next, created: head === null, changed: true };
    });

  /**
   * The owner's edit of a document: a new version with their text. `base` is the
   * version they edited; when an agent saved one since, nothing is saved and
   * `stale` is true, so their edit never hides the agent's. The summary keeps
   * the thread that wrote the document, which gets the comments.
   */
  const edit = (id: string, text: string, base: number) =>
    Effect.gen(function* () {
      const head = yield* summary(id);

      if (head === null || head.format !== "markdown") return { summary: null, stale: false };

      if (head.version !== base) return { summary: head, stale: true };

      const latest = yield* kv.get(ArtifactVersion, versionKey(id, head.version));

      if (Option.isSome(latest) && latest.value.html === text)
        return { summary: head, stale: false };

      const now = Date.now();
      const version = head.version + 1;
      const next: ArtifactSummary = { ...head, version, updatedAt: now };

      yield* kv.put(ArtifactVersion, versionKey(id, version), {
        artifactId: head.id,
        version,
        title: head.title,
        html: text,
        format: "markdown",
        threadId: head.threadId,
        author: "owner",
        at: now,
      });

      yield* kv.put(ArtifactSummary, summaryKey(id), next);

      const stale = version - ARTIFACT_VERSION_LIMIT;

      if (stale >= 1) yield* kv.remove(versionKey(id, stale));

      return { summary: next, stale: false };
    });

  const remove = (id: string) =>
    Effect.gen(function* () {
      for (const item of yield* versions(id)) yield* kv.remove(versionKey(id, item.version));

      yield* kv.remove(summaryKey(id));
    });

  return { list, summary, view, save, edit, remove };
};

export type ArtifactStore = ReturnType<typeof make>;
