import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  ToolResultEntry,
  UserEntry,
  type AgentChange,
  type Conversation,
  type EntryDraft,
  type Harness,
} from "@earendil-works/pi-durable";

/** What a fork in another thread takes over: the messages that the model sees at a point. */

const ownerless = { kind: "ownerless" } as const;

/** Pi's ids are plain numbers in its storage. */
// SAFETY: the number came from the id of a conversation or an entry (`SessionPoints.Point`).
const idOf = <Id extends number>(text: string) => Number(text) as Id;

const conversationAt = (harness: Harness, sessionId: string, ctx: Context) =>
  harness.conversation(idOf<Conversation["id"]>(sessionId), ctx);

type EntryId = Parameters<Conversation["fork"]>[0];

/** A copy of a conversation in the same thread that ends at `at`, or undefined when it is gone. */
export const forkAt = async (
  harness: Harness,
  { sessionId, at }: { readonly sessionId: string; readonly at: string },
  agent: AgentChange,
  ctx: Context,
) =>
  (await conversationAt(harness, sessionId, ctx))?.fork(
    idOf<EntryId>(at),
    { ownership: ownerless, agent },
    ctx,
  );

/** The messages of a conversation up to `at`, as JSON for another thread. */
export const exportAt = async (
  harness: Harness,
  { sessionId, at }: { readonly sessionId: string; readonly at: string },
  ctx: Context,
) => {
  const conversation = await conversationAt(harness, sessionId, ctx);

  if (conversation === undefined) return null;

  const { messages } = await conversation.context(ctx, { at: idOf<EntryId>(at) });

  // The other thread has a prompt and tools of its own.
  return JSON.stringify(messages.filter((message) => message.role !== "system"));
};

const draftOf = (message: Message): EntryDraft => {
  const model = [message];

  if (message.role === "assistant") return { kind: AssistantEntry.kind, model };

  if (message.role === "toolResult")
    return { kind: ToolResultEntry.kind, model, data: { diagnostics: [] } };

  return { kind: UserEntry.kind, model };
};

/** A new conversation that starts with the messages of `exportAt`. */
export const importInto = async (
  harness: Harness,
  json: string,
  agent: AgentChange,
  ctx: Context,
) => {
  const messages: ReadonlyArray<Message> = JSON.parse(json);

  return harness.createConversation(
    {
      ownership: ownerless,
      agent,
      init: async (tx, id) => {
        for (const message of messages) await tx.appendEntry(id, draftOf(message));
      },
    },
    ctx,
  );
};
