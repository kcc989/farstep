import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

/** An edit of a document that is not saved yet, kept on this device, one per document. */
export const DocumentDraft = Schema.Struct({
  markdown: Schema.String,
  /** The version that the person started from, or that holds what they saved last. */
  base: Schema.Number,
  /** What they saved last as `base`, when they did. */
  saved: Schema.NullOr(Schema.String),
});

export type DocumentDraft = typeof DocumentDraft.Type;

const Stored = Schema.fromJsonString(DocumentDraft);

const keyOf = (projectId: string, artifactId: string) =>
  `farstep.document.${projectId}.${artifactId}`;

export const readDocumentDraft = (projectId: string, artifactId: string): DocumentDraft | null => {
  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(Stored)(
        globalThis.localStorage.getItem(keyOf(projectId, artifactId)),
      ),
    );
  } catch {
    return null;
  }
};

/** With no storage in this browser window, a draft lasts as long as its page. */
export const KeepDocumentDraft = Command.make(
  "farstep/KeepDocumentDraft",
  {
    args: {
      projectId: Schema.String,
      artifactId: Schema.String,
      draft: Schema.NullOr(DocumentDraft),
    },
  },
  ({ projectId, artifactId, draft }) =>
    Effect.sync(() => {
      const key = keyOf(projectId, artifactId);

      try {
        if (draft === null) globalThis.localStorage.removeItem(key);
        else globalThis.localStorage.setItem(key, Schema.encodeSync(Stored)(draft));
      } catch {
        // Nothing to keep it in.
      }
    }),
);

const sameText = (one: string, other: string) => one.trimEnd() === other.trimEnd();

/**
 * The draft that counts over what the server has, or null. After a save the draft stands in until
 * the saved version is here, so that the old text does not come back for a moment.
 */
export const openDraft = (
  draft: DocumentDraft | null,
  current: { readonly version: number; readonly markdown: string },
) => {
  if (draft === null || sameText(draft.markdown, current.markdown)) return null;

  return isUnsaved(draft) || current.version < draft.base ? draft : null;
};

export const isUnsaved = (draft: DocumentDraft) =>
  draft.saved === null || !sameText(draft.markdown, draft.saved);
