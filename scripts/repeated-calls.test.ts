import { CredentialId } from "@farstep/contract/Ids";
import type { RepeatedCalls } from "@farstep/contract/Run";
import { expect, it } from "vitest";
import { summarize } from "./repeated-calls.ts";

const zero: RepeatedCalls = {
  eligible: 0,
  episodes: 0,
  maxDepth: 0,
  ineligible: 0,
  inconclusive: 0,
  incomplete: false,
};

const claude = CredentialId.make("cred_claude");

it("keeps runs that were not measured apart from runs with zero", () => {
  const worker = { threadKind: "worker" as const, credentialId: claude };

  const rows = summarize(
    [
      { ...worker, repeatedCalls: { ...zero, eligible: 20, episodes: 2, maxDepth: 4 } },
      {
        ...worker,
        repeatedCalls: { ...zero, eligible: 5, episodes: 1, maxDepth: 6, incomplete: true },
      },
      { ...worker, repeatedCalls: zero },
      worker,
      { threadKind: "orchestrator", credentialId: CredentialId.make("cred_gone") },
    ],
    [{ id: claude, provider: "claude-subscription" }],
  );

  expect(rows).toMatchObject([
    { kind: "orchestrator", provider: "unknown", runs: 1, measured: 0, episodes: 0 },
    {
      kind: "worker",
      provider: "claude-subscription",
      runs: 4,
      measured: 3,
      incomplete: 1,
      runsWithEpisode: 2,
      episodes: 3,
      maxDepth: 6,
      eligible: 25,
    },
  ]);
});
