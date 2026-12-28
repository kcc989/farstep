import * as Schema from "effect/Schema";
import { ThreadId } from "./Ids.ts";

/**
 * A folder on a person's Mac that a thread works in, in place of a workspace. The person opens it in
 * Farstep for Mac, which runs each call behind the sandbox of macOS. The server cannot open a folder
 * by itself: the app does only what the grant that it keeps allows.
 */
export const ThreadFolder = Schema.Struct({
  /** Made by the app for each time that the person says yes. */
  id: Schema.String,
  name: Schema.String,
  /** The whole path, for the agent. */
  path: Schema.String,
  /** The name of the Mac. */
  mac: Schema.String,
});

export type ThreadFolder = typeof ThreadFolder.Type;

/** One call of the agent's folder tools, for the app that holds the folder. */
export const FolderCall = Schema.Struct({
  id: Schema.String,
  tool: Schema.String,
  /** The arguments, as JSON. */
  input: Schema.String,
});

export type FolderCall = typeof FolderCall.Type;

export const FolderAnswer = Schema.Struct({
  text: Schema.String,
  isError: Schema.Boolean,
  /** A picture that the agent asked to see. */
  image: Schema.optionalKey(Schema.Struct({ data: Schema.String, mimeType: Schema.String })),
});

export type FolderAnswer = typeof FolderAnswer.Type;

/** A folder that a thread has now, for the Mac that holds it. One that is not listed is closed. */
export const OpenFolder = Schema.Struct({
  threadId: ThreadId,
  folderId: Schema.String,
  /** A call waits, and the app does not listen to this thread. */
  waiting: Schema.Boolean,
});

export type OpenFolder = typeof OpenFolder.Type;
