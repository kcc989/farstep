import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vitest";
import { guard } from "./Guard.ts";
import { CurrentSpace } from "./Spaces.ts";

const handlers = {
  Read: (_payload: { readonly projectId: string }) => CurrentSpace,
  Watch: (_payload: { readonly projectId: string }) =>
    Stream.concat(Stream.fromEffect(CurrentSpace), Stream.never),
};

const guarded = guard(handlers, new Set(["Watch"]), (_tag, ids) =>
  ids.projectId === "shared"
    ? Effect.succeed({ projectId: null, space: "team", until: Effect.sleep("20 millis") })
    : Effect.fail("not found"),
);

const own = Effect.provideService(CurrentSpace, "u_1");

describe("guard", () => {
  it("runs a call in the space that admit names, not in the caller's", async () => {
    expect(await Effect.runPromise(own(guarded.Read({ projectId: "shared" })))).toBe("team");
  });

  it("refuses what admit refuses", async () => {
    const read = Effect.runPromise(own(guarded.Read({ projectId: "other" })));

    await expect(read).rejects.toThrow("not found");
  });

  it("ends a stream when the caller loses access", async () => {
    const seen = await Effect.runPromise(
      own(Stream.runCollect(guarded.Watch({ projectId: "shared" }))),
    );

    expect([...seen]).toEqual(["team"]);
  });
});
