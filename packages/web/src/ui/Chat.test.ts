import { ThreadId } from "@farstep/contract/Ids";
import { Entry } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { chatItemsOf } from "./Chat.ts";

const routed = (id: string, thread: string) =>
  Entry.cases.Routed.make({
    id,
    at: 0,
    threadId: ThreadId.make(thread),
    title: thread,
    action: "followed-up",
  });

const answer = Entry.cases.Message.make({
  id: "9",
  at: 0,
  direction: "in",
  threadId: ThreadId.make("thr_a"),
  title: "thr_a",
  text: "The web part is done.",
});

it("shows a thread's answer in place of the row that said it was asked", () => {
  expect(chatItemsOf([routed("1", "thr_a"), answer]).map((item) => item.kind)).toEqual([
    "from-thread",
  ]);

  const [row, said] = chatItemsOf([routed("1", "thr_a"), routed("2", "thr_b"), answer]);

  expect(row).toMatchObject({ kind: "threads", threads: [{ threadId: "thr_b" }] });
  expect(said?.kind).toBe("from-thread");
});
