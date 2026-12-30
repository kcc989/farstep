import type { AgentEditRef } from "@farstep/contract/AgentEdit";
import { type Card, cardOf } from "@farstep/contract/Card";
import type { ProjectRef } from "@farstep/contract/Project";
import {
  type Author,
  Entry,
  type Attachment,
  type Fault,
  type Reaction,
  type ReplyTo,
  type SentComments,
  type WorkerReport,
} from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import { once } from "../client/Once.ts";

/** A thread row under a message: one the project started, or one it wrote to. */
export type ThreadLink = { readonly id: string; readonly threadId: string; readonly title: string };

interface Notice {
  readonly text: string;
  readonly edit?: AgentEditRef | undefined;
  readonly fault?: Fault | undefined;
}

/** Whether a notice only repeats the one before it. The two then show as one line. */
export const saysAgain = (before: Notice, next: Notice) =>
  before.text === next.text &&
  before.edit === undefined &&
  next.edit === undefined &&
  before.fault?.detail === next.fault?.detail;

/**
 * The project chat as people read it, like the Claude Code project chat: tool
 * steps stay out of view, and each started or followed-up thread hangs under
 * the reply that spun it out.
 */
export type ChatItem =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      readonly attachments: ReadonlyArray<Attachment>;
      /** Who wrote it, in a shared project. */
      readonly author: Author | null;
      /** The agent read it and did not reply. */
      readonly unanswered: boolean;
      /** The message that it answers. */
      readonly replyTo: ReplyTo | null;
      /** The comments that it is made of. */
      readonly comments: SentComments | undefined;
      readonly reactions: ReadonlyArray<Reaction>;
    }
  | {
      readonly kind: "agent";
      readonly id: string;
      readonly at: number;
      readonly text: string;
      /** Files that the agent shows. */
      readonly attachments: ReadonlyArray<Attachment>;
      readonly threads: ReadonlyArray<ThreadLink>;
      readonly reactions: ReadonlyArray<Reaction>;
    }
  | {
      readonly kind: "from-thread";
      readonly id: string;
      readonly at: number;
      readonly threadId: string;
      readonly title: string;
      readonly text: string;
      /** The other project that wrote it, in place of a thread of this one. */
      readonly project: ProjectRef | null;
      readonly report: WorkerReport | null;
      /** Files that the thread showed in the turn it reports. */
      readonly attachments: ReadonlyArray<Attachment>;
      readonly reactions: ReadonlyArray<Reaction>;
    }
  /** A message that the agent sent to another project. */
  | {
      readonly kind: "to-project";
      readonly id: string;
      readonly project: ProjectRef;
      readonly text: string;
    }
  | { readonly kind: "threads"; readonly id: string; readonly threads: ReadonlyArray<ThreadLink> }
  | {
      readonly kind: "notice";
      readonly id: string;
      readonly text: string;
      readonly edit: AgentEditRef | undefined;
      readonly fault: Fault | undefined;
      /** How many times in a row Farstep said it. */
      readonly times: number;
    }
  | {
      readonly kind: "card";
      readonly id: string;
      readonly at: number;
      readonly card: Card;
      /** The input of the tool call that made the card, to read it again with. */
      readonly input: string;
    }
  | {
      readonly kind: "artifact";
      readonly id: string;
      readonly entry: Extract<Entry, { _tag: "Artifact" }>;
    }
  | {
      readonly kind: "input";
      readonly id: string;
      readonly entry: Extract<Entry, { _tag: "McpInput" }>;
      readonly done: InputDone | null;
    }
  | {
      readonly kind: "app";
      readonly id: string;
      readonly entry: Extract<Entry, { _tag: "McpApp" }>;
    }
  /** What a person answered on a card that is not loaded here. */
  | { readonly kind: "said"; readonly id: string; readonly text: string }
  | {
      readonly kind: "approval";
      readonly id: string;
      readonly entry: Extract<Entry, { _tag: "Approval" }>;
      readonly done: ApprovalDone | null;
    };

export type ApprovalDone = Extract<Entry, { _tag: "ApprovalDone" }>;

export type InputDone = Extract<Entry, { _tag: "McpInputDone" }>;

/** How a question about a call ended. */
export type Ended = "once" | "always" | "deny" | "withdrawn";

export const endOf = (done: ApprovalDone): Ended =>
  done.withdrawn === true ? "withdrawn" : done.decision;

/** A card that waits for the person: it stands at the end of the chat, where they look. */
export const waitsHere = (item: { readonly kind: string; readonly done?: unknown }) =>
  (item.kind === "approval" || item.kind === "input") && item.done === null;

/** Whether the row is a card with the person's answer, which starts a turn as a message does. */
export const isAnswered = (item: {
  readonly kind: string;
  readonly done?: InputDone | ApprovalDone | null;
}) => item.done?.said !== undefined;

type Asked = Extract<Entry, { _tag: "McpInput" | "Approval" }>;

type Closing = InputDone | ApprovalDone;

/**
 * The cards of a transcript with their answers. A card with an answer stands where the person gave
 * it, so `at` a question gives nothing then, and `answer` gives the card.
 */
export const asksOf = (entries: ReadonlyArray<Entry>) => {
  const asked = new Map<string, Asked>();
  const closed = new Map<string, Closing>();

  for (const entry of entries) {
    if (Entry.guards.McpInput(entry)) asked.set(entry.inputId, entry);

    if (Entry.guards.Approval(entry)) asked.set(entry.approvalId, entry);

    if (Entry.guards.McpInputDone(entry)) closed.set(entry.inputId, entry);

    if (Entry.guards.ApprovalDone(entry)) closed.set(entry.approvalId, entry);
  }

  const card = (entry: Asked, done: Closing | null) =>
    Entry.guards.McpInput(entry)
      ? {
          kind: "input" as const,
          id: entry.id,
          entry,
          done: done !== null && Entry.guards.McpInputDone(done) ? done : null,
        }
      : {
          kind: "approval" as const,
          id: entry.id,
          entry,
          done: done !== null && Entry.guards.ApprovalDone(done) ? done : null,
        };

  return {
    question: (entry: Asked) => {
      const done = closed.get(Entry.guards.McpInput(entry) ? entry.inputId : entry.approvalId);

      return done?.said === undefined ? [card(entry, done ?? null)] : [];
    },
    answer: (done: Closing) => {
      const id = Entry.guards.McpInputDone(done) ? done.inputId : done.approvalId;
      const entry = asked.get(id);

      if (done.said === undefined || closed.get(id) !== done) return [];

      return entry === undefined
        ? [{ kind: "said" as const, id: done.id, text: done.said }]
        : [card(entry, done)];
    },
  };
};

/** The card in the result of a tool, if it holds one. */
export const cardIn = once((result: Extract<Entry, { _tag: "ToolResult" }>) =>
  result.isError ? Option.none<Card>() : cardOf(result.output),
);

export const chatItemsOf = once((entries: ReadonlyArray<Entry>): ReadonlyArray<ChatItem> => {
  const items: Array<ChatItem> = [];
  const inputs = new Map<string, string>();

  /** Where the items of the present turn start. A thread hangs under a reply of its own turn only. */
  let turnFrom = 0;

  const hang = (link: ThreadLink) => {
    const last = items.at(-1);

    if (last?.kind === "threads" || (last?.kind === "agent" && items.length > turnFrom)) {
      if (last.threads.some((item) => item.threadId === link.threadId)) return;

      items[items.length - 1] = { ...last, threads: [...last.threads, link] };

      return;
    }

    items.push({ kind: "threads", id: link.id, threads: [link] });
  };

  /** What a thread says has its title over it, so its row just before goes. */
  const pushFromThread = (item: Extract<ChatItem, { kind: "from-thread" }>) => {
    const last = items.at(-1);

    if (last?.kind === "threads") {
      const others = last.threads.filter((link) => link.threadId !== item.threadId);

      if (others.length === 0) items.pop();
      else items[items.length - 1] = { ...last, threads: others };
    }

    items.push(item);
  };

  const asks = asksOf(entries);

  for (const entry of entries)
    Entry.match(entry, {
      User: (item) =>
        items.push({
          kind: "user",
          id: item.id,
          at: item.at,
          text: item.text,
          attachments: item.attachments ?? [],
          author: item.author ?? null,
          unanswered: item.unanswered === true,
          replyTo: item.replyTo ?? null,
          comments: item.comments,
          reactions: item.reactions ?? [],
        }),
      Assistant: (item) => {
        const last = items.at(-1);

        // Threads started before the reply hang under it, as the reply that names them. A turn can
        // also start one with no words: its row stays when the next turn speaks of something else.
        const held = last?.kind === "threads" && items.length > turnFrom ? items.pop() : undefined;

        items.push({
          kind: "agent",
          id: item.id,
          at: item.at,
          text: item.text,
          attachments: item.attachments ?? [],
          threads: held?.kind === "threads" ? held.threads : [],
          reactions: item.reactions ?? [],
        });
      },
      Thinking: () => undefined,
      ToolCall: (item) => {
        inputs.set(item.callId, item.input);
      },
      ToolResult: (item) => {
        const card = cardIn(item);

        if (Option.isSome(card))
          items.push({
            kind: "card",
            id: item.id,
            at: item.at,
            card: card.value,
            input: inputs.get(item.callId) ?? "",
          });
      },
      Routed: (item) => hang({ id: item.id, threadId: item.threadId, title: item.title }),
      Report: (item) =>
        pushFromThread({
          kind: "from-thread",
          id: item.id,
          at: item.at,
          threadId: item.threadId,
          title: "",
          text: item.report.failureCause ?? item.report.summary,
          project: null,
          report: item.report,
          attachments: item.attachments ?? [],
          reactions: item.reactions ?? [],
        }),
      Message: (item) =>
        item.direction === "in"
          ? pushFromThread({
              kind: "from-thread",
              id: item.id,
              at: item.at,
              threadId: item.threadId,
              title: item.title,
              text: item.text,
              project: item.project ?? null,
              report: null,
              attachments: [],
              reactions: item.reactions ?? [],
            })
          : item.project === undefined
            ? hang({ id: item.id, threadId: item.threadId, title: item.title })
            : items.push({
                kind: "to-project",
                id: item.id,
                project: item.project,
                text: item.text,
              }),
      StateChanged: (item) => {
        if (item.state === "Working") turnFrom = items.length;
      },
      Artifact: (item) => items.push({ kind: "artifact", id: item.id, entry: item }),
      Notice: (item) => {
        const last = items.at(-1);

        if (last?.kind === "notice" && saysAgain(last, item))
          items[items.length - 1] = { ...last, times: last.times + 1 };
        else
          items.push({
            kind: "notice",
            id: item.id,
            text: item.text,
            edit: item.edit,
            fault: item.fault,
            times: 1,
          });
      },
      McpInput: (item) => items.push(...asks.question(item)),
      McpInputDone: (item) => items.push(...asks.answer(item)),
      McpApp: (item) => items.push({ kind: "app", id: item.id, entry: item }),
      Approval: (item) => items.push(...asks.question(item)),
      ApprovalDone: (item) => items.push(...asks.answer(item)),
    });

  return items;
});
