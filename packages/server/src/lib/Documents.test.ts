import {
  ArtifactId,
  type CommentChange,
  commentsMessage,
  type DocumentComment,
} from "@farstep/contract/Artifact";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as ArtifactStore from "./ArtifactStore.ts";
import { refusal } from "./Artifacts.ts";
import {
  agentReply,
  changeComments,
  type Changed,
  commentsText,
  markSent,
  sendId,
} from "./Documents.ts";

const at = (id: string) => ({ id, at: 1, author: undefined });

const after = (changed: Changed) => {
  if ("error" in changed) throw new Error(changed.error);

  return changed.comments;
};

const person = (comments: ReadonlyArray<DocumentComment>, change: CommentChange, id = "new") =>
  after(changeComments(comments, change, at(id)));

const add = (text: string, quote = "one", nth = 0): CommentChange => ({
  op: "add",
  quote,
  nth,
  text,
  version: 1,
});

/** Which place each of the two texts for the agent names. */
const placesTold = (nth: number, markdown: string) => {
  const comments = person([], add("Why?", "Ship it on Monday", nth), "a");

  return [
    commentsMessage({ id: "plan", title: "Plan", markdown }, comments),
    commentsText(markSent(comments, comments), markdown),
  ].map((text) => /occurrence \d/.exec(text)?.[0] ?? null);
};

it("keeps a comment waiting until the agent has all of it", () => {
  const first = person([], add("Why?"), "a");
  const sent = markSent(first, first);

  expect([first[0]?.waiting, sent[0]?.waiting]).toEqual([true, false]);

  // The person wrote more while the first message was on its way.
  const more = person(first, { op: "reply", id: "a", text: "And when?" });

  expect(markSent(more, first)[0]?.waiting).toBe(true);
});

it("tells the agent which one of the same passages a comment is on", () => {
  const twice =
    "# Plan\n\nShip it on **Monday**.\n\n- Ship it\n  on [Monday](https://a.example).\n";

  expect(placesTold(0, twice)).toEqual(["occurrence 1", "occurrence 1"]);
  expect(placesTold(1, twice)).toEqual(["occurrence 2", "occurrence 2"]);
  expect(placesTold(0, "Ship it on Monday, or on Tuesday.")).toEqual([null, null]);
});

it("takes a second try once, and never drops what was added in between", () => {
  const first = person([], add("Why?"), "a");

  expect(person(first, add("Why?"), "b")).toEqual(first);
  // After the agent has it, the same words are a new comment.
  expect(person(markSent(first, first), add("Why?"), "b")).toHaveLength(2);

  const answer: CommentChange = { op: "reply", id: "a", text: "And when?" };
  const more = person(first, answer);

  expect(person(more, answer)).toEqual(more);

  const ids = [first, more, person(first, add("How?"), "b")].map((all) => sendId("doc", all));

  expect(new Set(ids).size).toBe(3);
  expect(sendId("doc", first)).toBe(ids[0]);
});

it("lets the agent close only what the person sent, and the person open it again", () => {
  const waiting = person([], add("Why?"), "a");

  expect(after(agentReply(waiting, "a", "Done.", true, 2))[0]?.resolved).toBe(false);

  const closed = after(agentReply(markSent(waiting, waiting), "a", "Done.", true, 2));

  expect(closed[0]).toMatchObject({ resolved: true, waiting: false });

  const again = person(closed, { op: "reply", id: "a", text: "Not yet." });

  expect(again[0]).toMatchObject({ resolved: false, waiting: true });
});

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  Effect.runPromise(Effect.provideService(effect, RuntimeContext, testContext));

const read = <S extends Schema.Codec<unknown, unknown>>(schema: S, raw: string | undefined) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw);

/** Storage as `Kv.ts` has it: each value is JSON. */
const memory = () => {
  const rows = new Map<string, string>();

  return ArtifactStore.make({
    get: (schema, key) => Effect.sync(() => read(schema, rows.get(key))),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => void rows.set(key, raw)),
        Effect.orDie,
      ),
    list: (schema, prefix) =>
      Effect.sync(() =>
        [...rows].flatMap(([key, raw]) =>
          key.startsWith(prefix)
            ? Option.toArray(Option.map(read(schema, raw), (value) => [key, value] as const))
            : [],
        ),
      ),
    remove: (key) => Effect.sync(() => void rows.delete(key)),
  });
};

it("saves an edit only over the version that the person read", async () => {
  const store = memory();
  const project = ProjectId.make("p");
  const thread = ThreadId.make("t");
  const text = { id: ArtifactId.make("plan"), title: "Plan", html: "", tools: [] };

  const write = (markdown: string) => run(store.save({ ...text, markdown }, project, thread));

  const edit = (markdown: string, base: number) =>
    run(store.edit("plan", markdown, base, undefined));

  await write("One");
  await write("Two");

  expect(await edit("Mine", 1)).toMatchObject({ saved: false, summary: { version: 2 } });
  expect(await edit("Two", 2)).toMatchObject({ saved: true, summary: { version: 2 } });
  expect(await edit("Mine", 2)).toMatchObject({ saved: true, summary: { version: 3 } });

  const view = await run(store.view(text.id, null));

  expect(view?.current).toMatchObject({ markdown: "Mine", edited: {}, threadId: "t" });
  // An app from before documents still has a page to show.
  expect(view?.current.html).toContain("Mine");

  const known = await run(store.list);

  expect(refusal(known, { ...text, html: "<p>Hi</p>" })).toContain("is a document");
});
