import { expect, it } from "vitest";
import { isListed } from "./Spaces.ts";

it("gives a shared project's inbox only to the people who may open it", () => {
  const sharing = {
    sharedBy: "ann",
    access: "members" as const,
    members: ["ann", "bo"],
    replies: "auto" as const,
  };

  expect(["ann", "bo", "cy"].filter((id) => isListed(sharing, id, "team"))).toEqual(["ann", "bo"]);
  expect(isListed({ ...sharing, access: "everyone" }, "cy", "team")).toBe(true);

  // On both lists for a moment, while it is shared: it counts once, and by the rules of a shared one.
  expect(isListed(sharing, "ann", "own")).toBe(false);
  expect([isListed(undefined, "ann", "own"), isListed(undefined, "ann", "team")]).toEqual([
    true,
    false,
  ]);
});
