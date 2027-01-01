import { Effort } from "@farstep/contract/Controls";
import { ProjectId } from "@farstep/contract/Ids";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { StagedFile } from "./Attachments.ts";

/** The first message of a chat whose page opened before the server made it. */
export interface PendingChat {
  readonly text: string;
  readonly files: ReadonlyArray<StagedFile>;
  /** The model picked on Home, as "credentialId|model", or "" for the default. */
  readonly choice: string;
  readonly effort?: Effort | undefined;
  /** The server takes a message with the same id once. */
  readonly requestId: string;
}

const pending = new Map<string, PendingChat>();

/** A project id in the server's format, so a new chat can open its page at once. */
export const newProjectId = () =>
  ProjectId.make(`prj_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`);

/** The same shape without files, which a tab cannot keep over a reload. */
const Kept = Schema.fromJsonString(
  Schema.Struct({
    text: Schema.String,
    choice: Schema.String,
    effort: Schema.optional(Effort),
    requestId: Schema.String,
  }),
);

const keyOf = (projectId: string) => `farstep.first.${projectId}`;

/** A browser can refuse storage. The message is then held in memory only. */
const inStorage = <A>(use: (storage: Storage) => A): A | null => {
  try {
    return use(globalThis.sessionStorage);
  } catch {
    return null;
  }
};

/** Keep the first message for the chat page, which creates the chat and sends it. */
export const holdChat = (projectId: string, chat: Omit<PendingChat, "requestId">) => {
  const held = { ...chat, requestId: crypto.randomUUID() };

  pending.set(projectId, held);

  if (chat.files.length === 0)
    inStorage((storage) => {
      storage.setItem(
        keyOf(projectId),
        JSON.stringify({
          text: held.text,
          choice: held.choice,
          effort: held.effort,
          requestId: held.requestId,
        }),
      );
    });
};

/**
 * The held first message. A page that is loaded again before the server took it gets it again,
 * with the same request id, so it is never lost and never sent twice.
 */
export const takeChat = (projectId: string): PendingChat | null => {
  const chat = pending.get(projectId);

  pending.delete(projectId);

  if (chat !== undefined) return chat;

  const text = inStorage((storage) => storage.getItem(keyOf(projectId)));
  const kept = Option.getOrNull(Schema.decodeUnknownOption(Kept)(text));

  return kept === null ? null : { ...kept, files: [] };
};

/** The server has the message: the next load opens the chat as usual. */
export const sentChat = (projectId: string) => {
  inStorage((storage) => {
    storage.removeItem(keyOf(projectId));
  });
};
