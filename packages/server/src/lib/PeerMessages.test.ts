import type { AskCard } from "@farstep/contract/Ask";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Project } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { type Deps, send, type Side } from "./PeerMessages.ts";

const projectOf = (id: string, name: string, more: Partial<Project> = {}): Project => ({
  id: ProjectId.make(id),
  name,
  instructions: "",
  repositories: [],
  environmentId: null,
  model: null,
  orchestratorId: ThreadId.make(`thr_${id}`),
  mcp: [],
  createdAt: 0,
  ...more,
});

const CLOSED: Side = { takes: true, always: false, owes: false };

/** One call of the tool by "Website", with what each side saved. No card gets a yes. */
const call = async (
  wanted: string,
  given: {
    readonly self?: Partial<Project>;
    readonly others?: ReadonlyArray<Project>;
    readonly mine?: Partial<Side>;
    readonly theirs?: Partial<Side>;
    readonly text?: string;
    /** Another call took the one answer after this one looked. */
    readonly late?: boolean;
    /** The other project turned messages off after this one looked. */
    readonly off?: boolean;
  } = {},
) => {
  const cards: Array<AskCard> = [];
  const delivered: Array<{ readonly to: string; readonly isAnswer: boolean }> = [];
  const returned: Array<number | null> = [];
  const self = projectOf("prj_web", "Website", given.self);

  const deps: Deps = {
    self,
    others: Effect.succeed([self, ...(given.others ?? [projectOf("prj_news", "Newsletter")])]),
    side: (id) => Effect.succeed({ ...CLOSED, ...(id === self.id ? given.mine : given.theirs) }),
    approve: (_input, card) =>
      Effect.sync(() => {
        cards.push(card);

        return { ok: false, message: "The owner has a card." };
      }),
    room: () => Effect.succeed("free"),
    deliver: (to, _text, isAnswer) =>
      Effect.sync(() => {
        delivered.push({ to: to.id, isAnswer });

        return given.off !== true;
      }),
    claim: (_to, _text, isAnswer) =>
      Effect.succeed(
        isAnswer && given.late === true ? "gone" : { at: 9, owed: isAnswer ? 5 : null },
      ),
    giveBack: (_to, _text, { owed }) => Effect.sync(() => void returned.push(owed)),
    sent: () => Effect.void,
  };

  // SAFETY: the runtime context is only for the Durable Object's own calls.
  const result = await Effect.runPromise(
    send(deps, wanted, given.text ?? "Which day does it go out?") as Effect.Effect<{
      readonly ok: boolean;
      readonly message: string;
    }>,
  );

  return { ...result, cards, delivered, returned };
};

it("asks first, with the whole message, and sends nothing before the yes", async () => {
  const asked = await call("newsletter");

  expect(asked).toMatchObject({ ok: false, delivered: [] });
  expect(asked.cards[0]?.facts[0]?.text).toBe("Which day does it go out?");

  // One side took its lasting yes back.
  expect(await call("Newsletter", { mine: { always: true } })).toMatchObject({ delivered: [] });
  expect(await call("Newsletter", { theirs: { always: true } })).toMatchObject({ delivered: [] });
  expect(await call("Newsletter", { theirs: { owes: true } })).toMatchObject({ delivered: [] });
});

it("needs no card after a lasting yes, or for the answer to a message", async () => {
  const always = await call("Newsletter", { mine: { always: true }, theirs: { always: true } });
  const answer = await call("prj_news", { mine: { owes: true } });

  expect(always).toMatchObject({ ok: true, cards: [] });
  expect(always.delivered).toEqual([{ to: "prj_news", isAnswer: false }]);
  expect(answer).toMatchObject({ ok: true, cards: [] });
  expect(answer.delivered).toEqual([{ to: "prj_news", isAnswer: true }]);
});

it("uses the answer to a message once, and gives it back when it does not go", async () => {
  const late = await call("Newsletter", { mine: { owes: true }, late: true });

  expect(late).toMatchObject({ ok: false, delivered: [] });
  expect(late.cards).toHaveLength(1);
  expect(await call("Newsletter", { mine: { owes: true }, off: true })).toMatchObject({
    ok: false,
    returned: [5],
  });
});

it("reaches no project that is shared or has messages off, and no chat", async () => {
  const yes = { mine: { always: true, owes: true }, theirs: { always: true } };

  const sharing = {
    access: "everyone" as const,
    members: [],
    sharedBy: "usr_a",
    replies: "auto" as const,
  };

  const closed: ReadonlyArray<Partial<Project>> = [
    { sharing },
    { projectMessages: false },
    { kind: "conversation" },
  ];

  for (const more of closed) {
    const others = [projectOf("prj_news", "Newsletter", more)];

    expect(await call("Newsletter", { ...yes, others })).toMatchObject({
      ok: false,
      delivered: [],
    });
    expect(await call("Newsletter", { ...yes, self: more })).toMatchObject({
      ok: false,
      delivered: [],
    });
  }

  // Two of the same name: the agent must say which one.
  const twins = [projectOf("prj_a", "News"), projectOf("prj_b", "News")];

  expect(await call("News", { ...yes, others: twins })).toMatchObject({ ok: false, delivered: [] });
});
