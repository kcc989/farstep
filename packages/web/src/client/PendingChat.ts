import { ProjectId } from "@farstep/contract/Ids";
import type { StagedFile } from "./Attachments.ts";

/** The first message of a chat whose page opened before the server made it. */
export interface PendingChat {
  readonly text: string;
  readonly files: ReadonlyArray<StagedFile>;
  /** The model picked on Home, as "credentialId|model", or "" for the default. */
  readonly choice: string;
}

const pending = new Map<string, PendingChat>();

/** A project id in the server's format, so a new chat can open its page at once. */
export const newProjectId = () =>
  ProjectId.make(`prj_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`);

/** Keep the first message for the chat page, which creates the chat and sends it. */
export const holdChat = (projectId: string, chat: PendingChat) => pending.set(projectId, chat);

/** The held first message, once: a reload or a second visit opens the chat as usual. */
export const takeChat = (projectId: string): PendingChat | null => {
  const chat = pending.get(projectId) ?? null;

  pending.delete(projectId);

  return chat;
};
