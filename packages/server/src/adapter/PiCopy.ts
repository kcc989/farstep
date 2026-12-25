import type { Context } from "@earendil-works/chord/context";
import type { AgentChange, Conversation, Harness } from "@earendil-works/pi-durable";

/** Pi's ids are plain numbers in its storage. */
// SAFETY: the number came from the id of a conversation or an entry (`SessionPoints.Point`).
const idOf = <Id extends number>(text: string) => Number(text) as Id;

/** A copy of a conversation that ends at the entry `at`, or undefined when it is gone. */
export const copyAt = async (
  harness: Harness,
  { sessionId, at }: { readonly sessionId: string; readonly at: string },
  agent: AgentChange,
  ctx: Context,
) =>
  (await harness.conversation(idOf<Conversation["id"]>(sessionId), ctx))?.fork(
    idOf<Parameters<Conversation["fork"]>[0]>(at),
    { ownership: { kind: "ownerless" }, agent },
    ctx,
  );
