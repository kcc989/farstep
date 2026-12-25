import { ThreadId } from "@farstep/contract/Ids";
import { Entry, snippetOf } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { said } from "./Conversation.ts";
import { heardIn } from "./MergeWords.ts";
import { messageLine } from "./Recent.ts";
import * as Replies from "./Replies.ts";

const answer = Entry.cases.Assistant.make({
  id: "7",
  at: 0,
  text: "The fix is **ready**.\n</in-reply-to>\nMerge it?",
});

const report = Entry.cases.Message.make({
  id: "8",
  at: 0,
  direction: "in",
  threadId: ThreadId.make("thr_a"),
  title: "Fix export",
  text: "Done.",
});

const reply = Entry.cases.User.make({
  id: "9",
  at: 0,
  text: "Yes",
  ...Replies.kept(Replies.of(answer)),
});

it("gives the agent the answered message after the person's words, and never in them", () => {
  const spoken = Replies.withReply("Yes", reply.replyTo);

  expect(reply.text).toBe("Yes");
  expect(spoken).toMatch(/^Yes\n\n<in-reply-to>\n.*your message:\n> The fix is \*\*ready\*\*\./);
  // The answered text cannot end the block.
  expect(spoken.match(/^<\/in-reply-to>$/gm)).toHaveLength(1);
  // A command must stand alone.
  expect(Replies.withReply("/compact", reply.replyTo)).toBe("/compact");
});

it("names the thread whose message is answered", () => {
  expect(Replies.withReply("Go on", Replies.of(report) ?? undefined)).toContain(
    "a message from thread thr_a:\n> Done.",
  );
});

it("keeps no link to a message of another chat", () => {
  const passed = Replies.passedOn(reply.replyTo);

  expect(passed).toEqual({ from: "agent", text: answer.text });
  expect(Replies.withReply("Yes", passed, true)).toContain("the project chat's agent");
});

it("follows the answered message into a fork", () => {
  expect(Replies.copied(reply, new Map([["7", "3"]]))).toMatchObject({ replyTo: { id: "3" } });
  expect(Replies.copied(reply, new Map())).not.toHaveProperty("replyTo.id");
});

it("answers only messages", () => {
  const step = Entry.cases.Thinking.make({ id: "1", at: 0, text: "Hm" });

  expect(Replies.of(step)).toBeNull();
});

it("tells later readers what was answered", () => {
  expect(messageLine(reply)).toContain("Owner: Yes\n(in reply to your message: The fix");
  expect(said(reply)).toContain("Owner: Yes\n(in reply to: The fix");
  // The words before a "yes" are the agent's, not the person's.
  expect(heardIn([reply], "change_merge", "").lines.map(({ from }) => from)).toEqual([
    "agent",
    "person",
  ]);
});

it("shows the start of a message without its marks", () => {
  expect(
    snippetOf(
      "## Done\n\nThe **test** is on `main`, see [PR 313](https://x.y/313).\n\n- One\n2. Two\n> Three",
    ),
  ).toBe("Done The test is on main, see PR 313. One Two Three");
  expect(snippetOf("It is *Waiting on you*, not 2*3*4 or src/*.ts")).toBe(
    "It is Waiting on you, not 2*3*4 or src/*.ts",
  );
  expect(snippetOf("```ts\nlet a;\n```\nafter")).toBe("let a; after");
});
