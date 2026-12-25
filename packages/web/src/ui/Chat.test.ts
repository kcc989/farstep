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

const said = (id: string) => Entry.cases.Assistant.make({ id, at: 0, text: id });

const turn = Entry.cases.StateChanged.make({ id: "0", at: 0, state: "Working" });

const rowsOf = (...entries: ReadonlyArray<Entry>) =>
  chatItemsOf(entries).map((item) => [
    item.kind,
    "threads" in item ? item.threads.map(({ threadId }) => threadId) : [],
  ]);

it("hangs a thread under a reply of the turn that started it, not of the next turn", () => {
  expect(rowsOf(turn, routed("1", "thr_a"), said("2"))).toEqual([["agent", ["thr_a"]]]);

  // Started with no words. Then the chat speaks of another thread.
  expect(rowsOf(turn, routed("1", "thr_a"), turn, said("2"))).toEqual([
    ["threads", ["thr_a"]],
    ["agent", []],
  ]);

  expect(rowsOf(turn, said("1"), turn, routed("2", "thr_a"))).toEqual([
    ["agent", []],
    ["threads", ["thr_a"]],
  ]);
});
